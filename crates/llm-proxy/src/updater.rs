//! 版本检查、BLAKE3 清单校验与安装包后台下载。
//!
//! 所有外网请求均收口于 `zembla-llm-proxy`，不依赖 `storage` 或作品目录。

use crate::{Error, Result};
use reqwest::{Client, StatusCode, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

pub const DEFAULT_RELEASE_API_URL: &str =
    "https://api.github.com/repos/FifteenYouth/Zembla/releases/latest";
pub const MANIFEST_ASSET_NAME: &str = "latest.json";

const USER_AGENT: &str = concat!(
    "Zembla/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/FifteenYouth/Zembla)"
);
const MAX_MANIFEST_BYTES: usize = 64 * 1024;
const MAX_RELEASE_JSON_BYTES: usize = 512 * 1024;
const MAX_INSTALLER_BYTES: u64 = 256 * 1024 * 1024;
const REQUEST_TIMEOUT_SECS: u64 = 15;
const DOWNLOAD_TIMEOUT_SECS: u64 = 300;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReleaseManifest {
    pub version: String,
    pub asset: String,
    pub blake3: String,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub notes: String,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub blake3: Option<String>,
    pub size: Option<u64>,
    pub verified_manifest: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StagedUpdate {
    pub version: String,
    pub installer_path: PathBuf,
    pub blake3: String,
    pub size: u64,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

/// 解析严格的稳定三段语义化版本（忽略单个前导 `v`/`V`，拒绝预发布后缀）。
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim();
    let core = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn normalize_version(raw: &str) -> Option<String> {
    let (major, minor, patch) = parse_semver(raw)?;
    Some(format!("{major}.{minor}.{patch}"))
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    match (parse_semver(current), parse_semver(candidate)) {
        (Some(cur), Some(next)) => next > cur,
        _ => false,
    }
}

pub fn validate_github_url(raw: &str) -> Result<Url> {
    let url = Url::parse(raw.trim()).map_err(|_| Error::Config("更新地址格式无效。".into()))?;
    let host = url
        .host_str()
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| Error::Config("更新地址缺少主机名。".into()))?;
    #[cfg(test)]
    if url.scheme() == "http" && matches!(host.as_str(), "127.0.0.1" | "localhost") {
        return Ok(url);
    }
    if url.scheme() != "https" {
        return Err(Error::Config("更新请求仅允许 HTTPS 地址。".into()));
    }
    let allowed = matches!(host.as_str(), "api.github.com" | "github.com")
        || host.ends_with(".githubusercontent.com");
    if !allowed {
        return Err(Error::Config("仅允许访问 GitHub 官方发布域名。".into()));
    }
    Ok(url)
}

pub fn validate_installer_name(name: &str) -> Result<()> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || trimmed != name
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains('\0')
        || trimmed.contains(':')
        || !trimmed.to_ascii_lowercase().ends_with(".exe")
    {
        return Err(Error::Config("更新安装包文件名无效。".into()));
    }
    Ok(())
}

fn validate_blake3_hex(hash: &str) -> Result<String> {
    let lower = hash.trim().to_ascii_lowercase();
    if lower.len() != 64 || !lower.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::Config("更新包 BLAKE3 校验摘要无效。".into()));
    }
    Ok(lower)
}

pub fn hash_file_blake3(path: &Path) -> Result<(String, u64)> {
    let mut file =
        File::open(path).map_err(|err| Error::Network(format!("无法读取文件：{err}")))?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|err| Error::Network(format!("读取文件失败：{err}")))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total = total
            .checked_add(n as u64)
            .ok_or_else(|| Error::Network("更新包体积超出限制。".into()))?;
    }
    Ok((hasher.finalize().to_hex().to_string(), total))
}

fn build_client(timeout_secs: u64) -> Result<Client> {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.stop();
            }
            if validate_github_url(attempt.url().as_str()).is_ok() {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|err| Error::Network(format!("无法初始化更新客户端：{err}")))
}

async fn fetch_bounded_bytes(
    client: &Client,
    url: &Url,
    accept: &str,
    limit: usize,
) -> Result<(StatusCode, Vec<u8>)> {
    let mut resp = client
        .get(url.clone())
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::ACCEPT, accept)
        .send()
        .await
        .map_err(|err| Error::Network(format!("检查更新失败：{err}")))?;
    let status = resp.status();
    let mut bytes = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|err| Error::Network(format!("读取更新信息失败：{err}")))?
    {
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err(Error::Network("更新响应内容过大。".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((status, bytes))
}

pub async fn check_latest_update(current_version: &str) -> Result<UpdateCheckResult> {
    check_latest_update_from(DEFAULT_RELEASE_API_URL, current_version).await
}

pub async fn check_latest_update_from(
    api_url: &str,
    current_version: &str,
) -> Result<UpdateCheckResult> {
    let url = validate_github_url(api_url)?;
    let client = build_client(REQUEST_TIMEOUT_SECS)?;
    let (status, body) = fetch_bounded_bytes(
        &client,
        &url,
        "application/vnd.github+json",
        MAX_RELEASE_JSON_BYTES,
    )
    .await?;
    let normalized_current =
        normalize_version(current_version).unwrap_or_else(|| current_version.trim().to_owned());
    if status == StatusCode::NOT_FOUND {
        return Ok(UpdateCheckResult {
            current_version: normalized_current.clone(),
            latest_version: normalized_current,
            has_update: false,
            release_url: String::new(),
            notes: String::new(),
            asset_name: None,
            download_url: None,
            blake3: None,
            size: None,
            verified_manifest: false,
        });
    }
    if !status.is_success() {
        return Err(Error::Network(format!(
            "检查更新服务返回异常状态：HTTP {}",
            status.as_u16()
        )));
    }
    let release: GithubRelease =
        serde_json::from_slice(&body).map_err(|_| Error::Network("更新信息格式无效。".into()))?;
    let latest_version =
        normalize_version(&release.tag_name).unwrap_or_else(|| release.tag_name.trim().to_owned());
    let release_url = validate_github_url(&release.html_url)
        .map(|u| u.to_string())
        .unwrap_or_default();
    let release_notes = release.body.unwrap_or_default();

    if !is_newer_version(&normalized_current, &release.tag_name) {
        return Ok(UpdateCheckResult {
            current_version: normalized_current,
            latest_version,
            has_update: false,
            release_url,
            notes: release_notes,
            asset_name: None,
            download_url: None,
            blake3: None,
            size: None,
            verified_manifest: false,
        });
    }

    let manifest_asset = release
        .assets
        .iter()
        .find(|asset| asset.name == MANIFEST_ASSET_NAME);
    if let Some(manifest_asset) = manifest_asset
        && let Ok(manifest_url) = validate_github_url(&manifest_asset.browser_download_url)
        && let Ok((m_status, m_bytes)) = fetch_bounded_bytes(
            &client,
            &manifest_url,
            "application/octet-stream",
            MAX_MANIFEST_BYTES,
        )
        .await
        && m_status.is_success()
        && let Ok(manifest) = serde_json::from_slice::<ReleaseManifest>(&m_bytes)
        && parse_semver(&manifest.version) == parse_semver(&release.tag_name)
        && validate_installer_name(&manifest.asset).is_ok()
        && let Ok(blake3) = validate_blake3_hex(&manifest.blake3)
        && (1..=MAX_INSTALLER_BYTES).contains(&manifest.size)
        && let Some(exe_asset) = release.assets.iter().find(|a| a.name == manifest.asset)
        && let Ok(download_url) = validate_github_url(&exe_asset.browser_download_url)
    {
        return Ok(UpdateCheckResult {
            current_version: normalized_current,
            latest_version,
            has_update: true,
            release_url,
            notes: manifest.notes.unwrap_or(release_notes),
            asset_name: Some(manifest.asset),
            download_url: Some(download_url.to_string()),
            blake3: Some(blake3),
            size: Some(manifest.size),
            verified_manifest: true,
        });
    }

    Ok(UpdateCheckResult {
        current_version: normalized_current,
        latest_version,
        has_update: true,
        release_url,
        notes: release_notes,
        asset_name: None,
        download_url: None,
        blake3: None,
        size: None,
        verified_manifest: false,
    })
}

fn prune_other_versions(updates_root: &Path, keep_version: &str) {
    let Ok(entries) = fs::read_dir(updates_root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() && entry.file_name().to_string_lossy() != keep_version {
            let _ = fs::remove_dir_all(path);
        }
    }
}

pub async fn download_and_verify_update(
    download_url: &str,
    updates_root: &Path,
    asset_name: &str,
    version: &str,
    expected_blake3: &str,
    expected_size: u64,
) -> Result<StagedUpdate> {
    let url = validate_github_url(download_url)?;
    validate_installer_name(asset_name)?;
    let normalized_version =
        normalize_version(version).ok_or_else(|| Error::Config("更新版本号格式无效。".into()))?;
    let expected_hash = validate_blake3_hex(expected_blake3)?;
    if !(1..=MAX_INSTALLER_BYTES).contains(&expected_size) {
        return Err(Error::Config("更新安装包体积无效。".into()));
    }

    let version_dir = updates_root.join(&normalized_version);
    fs::create_dir_all(&version_dir)
        .map_err(|err| Error::Network(format!("无法创建更新缓存目录：{err}")))?;
    let target = version_dir.join(asset_name);

    if target.is_file()
        && let Ok((actual_hash, actual_size)) = hash_file_blake3(&target)
        && actual_size == expected_size
        && actual_hash == expected_hash
    {
        prune_other_versions(updates_root, &normalized_version);
        return Ok(StagedUpdate {
            version: normalized_version,
            installer_path: target,
            blake3: expected_hash,
            size: expected_size,
        });
    }

    let part_path = version_dir.join(format!("{asset_name}.part"));
    let _ = fs::remove_file(&part_path);

    let client = build_client(DOWNLOAD_TIMEOUT_SECS)?;
    let mut resp = client
        .get(url)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .send()
        .await
        .map_err(|err| Error::Network(format!("下载更新包失败：{err}")))?;
    if !resp.status().is_success() {
        return Err(Error::Network(format!(
            "下载更新包返回异常状态：HTTP {}",
            resp.status().as_u16()
        )));
    }

    let mut file = File::create(&part_path)
        .map_err(|err| Error::Network(format!("无法创建临时更新文件：{err}")))?;
    let mut hasher = blake3::Hasher::new();
    let mut written: u64 = 0;

    let download_result: Result<()> = async {
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|err| Error::Network(format!("接收更新包中断：{err}")))?
        {
            written = written
                .checked_add(chunk.len() as u64)
                .ok_or_else(|| Error::Network("更新包超出声明体积。".into()))?;
            if written > expected_size {
                return Err(Error::Network("更新包实际体积超出清单声明。".into()));
            }
            hasher.update(&chunk);
            file.write_all(&chunk)
                .map_err(|err| Error::Network(format!("写入临时更新文件失败：{err}")))?;
        }
        file.flush()
            .map_err(|err| Error::Network(format!("刷新临时更新文件失败：{err}")))?;
        file.sync_all()
            .map_err(|err| Error::Network(format!("落盘临时更新文件失败：{err}")))?;
        Ok(())
    }
    .await;

    drop(file);
    if let Err(err) = download_result {
        let _ = fs::remove_file(&part_path);
        return Err(err);
    }

    let actual_hash = hasher.finalize().to_hex().to_string();
    if written != expected_size || actual_hash != expected_hash {
        let _ = fs::remove_file(&part_path);
        return Err(Error::Network(
            "更新包校验失败（体积或 BLAKE3 摘要不匹配），已丢弃。".into(),
        ));
    }

    if target.exists() {
        let _ = fs::remove_file(&target);
    }
    fs::rename(&part_path, &target).map_err(|err| {
        let _ = fs::remove_file(&part_path);
        Error::Network(format!("保存更新包失败：{err}"))
    })?;
    prune_other_versions(updates_root, &normalized_version);

    Ok(StagedUpdate {
        version: normalized_version,
        installer_path: target,
        blake3: expected_hash,
        size: expected_size,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[test]
    fn semver_comparison_rejects_prerelease_and_orders_versions() {
        assert_eq!(parse_semver("v1.0.0"), Some((1, 0, 0)));
        assert_eq!(parse_semver("1.2.10"), Some((1, 2, 10)));
        assert_eq!(parse_semver("1.0.0-rc.1"), None);
        assert_eq!(parse_semver("1.0"), None);
        assert!(is_newer_version("0.9.9", "v1.0.0"));
        assert!(is_newer_version("1.0.0", "1.0.1"));
        assert!(!is_newer_version("1.0.0", "1.0.0"));
        assert!(!is_newer_version("1.0.0", "1.1.0-beta.1"));
        assert!(!is_newer_version("1.2.0", "1.1.9"));
    }

    #[test]
    fn github_url_validation_rejects_non_https_and_foreign_hosts() {
        assert!(validate_github_url(DEFAULT_RELEASE_API_URL).is_ok());
        assert!(
            validate_github_url("https://objects.githubusercontent.com/release/setup.exe").is_ok()
        );
        assert!(validate_github_url("http://github.com/FifteenYouth/Zembla").is_err());
        assert!(validate_github_url("https://evilgithub.com/setup.exe").is_err());
        assert!(validate_github_url("https://fakegithubusercontent.com/setup.exe").is_err());
        assert!(validate_installer_name("Zembla_1.0.1_x64-setup.exe").is_ok());
        assert!(validate_installer_name("../Zembla_1.0.1_x64-setup.exe").is_err());
        assert!(validate_installer_name("Zembla.msi").is_err());
    }

    async fn spawn_mock_release_server(
        installer_bytes: Vec<u8>,
        manifest_json: String,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base = format!("http://{addr}");
        let release_json = serde_json::json!({
            "tag_name": "v1.1.0",
            "html_url": "https://github.com/FifteenYouth/Zembla/releases/tag/v1.1.0",
            "body": "release body",
            "assets": [
                { "name": "latest.json", "browser_download_url": format!("{base}/latest.json") },
                { "name": "Zembla_1.1.0_x64-setup.exe", "browser_download_url": format!("{base}/setup.exe") }
            ]
        })
        .to_string();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut req_buf = [0u8; 2048];
                let Ok(n) = stream.read(&mut req_buf).await else {
                    continue;
                };
                if n == 0 {
                    continue;
                }
                let req = String::from_utf8_lossy(&req_buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/");
                let (content_type, body): (&str, Vec<u8>) = match path {
                    "/latest" => ("application/json", release_json.as_bytes().to_vec()),
                    "/latest.json" => ("application/json", manifest_json.as_bytes().to_vec()),
                    "/setup.exe" => ("application/octet-stream", installer_bytes.clone()),
                    _ => ("text/plain", b"not found".to_vec()),
                };
                let status = if path == "/latest" || path == "/latest.json" || path == "/setup.exe"
                {
                    "200 OK"
                } else {
                    "404 Not Found"
                };
                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes()).await;
                let _ = stream.write_all(&body).await;
            }
        });
        (format!("{base}/latest"), handle)
    }

    #[tokio::test]
    async fn check_and_download_verifies_blake3_reuses_cache_and_rejects_tampering() {
        let payload = b"MZ-fake-nsis-installer-payload".to_vec();
        let hash = blake3::hash(&payload).to_hex().to_string();
        let manifest = serde_json::json!({
            "version": "1.1.0",
            "asset": "Zembla_1.1.0_x64-setup.exe",
            "blake3": hash,
            "size": payload.len(),
            "notes": "修复若干问题"
        })
        .to_string();

        let (api_url, server) = spawn_mock_release_server(payload.clone(), manifest).await;
        let checked = check_latest_update_from(&api_url, "1.0.0").await.unwrap();
        assert!(checked.has_update);
        assert!(checked.verified_manifest);
        assert_eq!(checked.latest_version, "1.1.0");
        assert_eq!(checked.notes, "修复若干问题");

        let dir = tempfile::tempdir().unwrap();
        let staged = download_and_verify_update(
            checked.download_url.as_deref().unwrap(),
            dir.path(),
            checked.asset_name.as_deref().unwrap(),
            &checked.latest_version,
            checked.blake3.as_deref().unwrap(),
            checked.size.unwrap(),
        )
        .await
        .unwrap();
        assert!(staged.installer_path.exists());
        assert_eq!(staged.blake3, hash);

        // Cache hit when called again
        let cached = download_and_verify_update(
            checked.download_url.as_deref().unwrap(),
            dir.path(),
            checked.asset_name.as_deref().unwrap(),
            &checked.latest_version,
            checked.blake3.as_deref().unwrap(),
            checked.size.unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(cached, staged);

        // Reject tampered hash
        let wrong_hash = "0".repeat(64);
        assert!(
            download_and_verify_update(
                checked.download_url.as_deref().unwrap(),
                dir.path(),
                "tampered.exe",
                "1.1.0",
                &wrong_hash,
                payload.len() as u64,
            )
            .await
            .is_err()
        );
        assert!(!dir.path().join("1.1.0").join("tampered.exe").exists());
        server.abort();
    }
}
