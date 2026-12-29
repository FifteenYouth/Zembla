//! Forge 工作台视图存储层：列举与只读加载（经 `WorkRoot` 边界）。

use crate::{Error, Result, encoding::detect_text, work_fs::WorkRoot};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::io::ErrorKind;
use zembla_core::{
    forge::{MAX_FORGE_FILE_BYTES, parse_forge_manifest},
    naming::comparison_key,
    path::WorkPath,
    work::{FileKind, Manifest, classify_file},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForgeViewKind {
    File,
    Bundle,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgeViewSummary {
    pub id: String,
    pub title: String,
    pub description: String,
    pub renderer: String,
    pub kind: ForgeViewKind,
    pub manifest_path: String,
    pub data_path: Option<String>,
    pub html_path: Option<String>,
    pub valid: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgeViewDetail {
    pub summary: ForgeViewSummary,
    pub manifest_raw: String,
    pub manifest_hash: String,
    pub data_raw: String,
    pub data_hash: String,
    pub html_raw: Option<String>,
    pub html_hash: Option<String>,
}

fn workbench_root_path(manifest: &Manifest) -> Result<WorkPath> {
    let trimmed = manifest
        .groups
        .workbench
        .split(['/', '\\'])
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    WorkPath::new(trimmed).map_err(Into::into)
}

fn is_inside_workbench(manifest: &Manifest, path: &WorkPath) -> Result<bool> {
    let root = workbench_root_path(manifest)?;
    let root_key = comparison_key(root.as_str());
    let path_key = comparison_key(path.as_str());
    Ok(path_key
        .strip_prefix(&root_key)
        .is_some_and(|suffix| suffix.starts_with('/')))
}

fn has_suffix_ci(value: &str, suffix: &str) -> bool {
    let v_len = value.len();
    let s_len = suffix.len();
    v_len > s_len
        && value.is_char_boundary(v_len - s_len)
        && value[v_len - s_len..].eq_ignore_ascii_case(suffix)
}

fn file_stem_fallback(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    for suffix in [".forge.json", ".board.json"] {
        if has_suffix_ci(name, suffix) {
            return name[..name.len() - suffix.len()].to_owned();
        }
    }
    name.to_owned()
}

fn read_text_and_hash(root: &WorkRoot, path: &WorkPath) -> Result<(String, Vec<u8>, String)> {
    let bytes = root.read(path)?;
    if bytes.len() > MAX_FORGE_FILE_BYTES {
        return Err(Error::InvalidPath(format!(
            "工作台文件超过大小限制（{} KiB）：{}",
            MAX_FORGE_FILE_BYTES / 1024,
            path
        )));
    }
    let detected = detect_text(&bytes);
    let text = detected
        .text
        .ok_or_else(|| Error::InvalidPath(format!("工作台文件不是有效的 UTF-8 文本：{path}")))?
        .replace("\r\n", "\n");
    let hash = blake3::hash(&bytes).to_hex().to_string();
    Ok((text, bytes, hash))
}

fn build_file_summary(manifest_path: &WorkPath, raw_text: &str) -> ForgeViewSummary {
    match parse_forge_manifest(raw_text) {
        Ok(parsed) => ForgeViewSummary {
            id: manifest_path.as_str().to_owned(),
            title: parsed.title,
            description: parsed.description,
            renderer: parsed.renderer,
            kind: ForgeViewKind::File,
            manifest_path: manifest_path.as_str().to_owned(),
            data_path: None,
            html_path: None,
            valid: true,
            error: None,
        },
        Err(err) => ForgeViewSummary {
            id: manifest_path.as_str().to_owned(),
            title: file_stem_fallback(manifest_path.as_str()),
            description: String::new(),
            renderer: "builtin:graph".into(),
            kind: ForgeViewKind::File,
            manifest_path: manifest_path.as_str().to_owned(),
            data_path: None,
            html_path: None,
            valid: false,
            error: Some(err.to_string()),
        },
    }
}

fn build_bundle_summary(
    dir_path: &WorkPath,
    manifest_path: &WorkPath,
    raw_text: &str,
) -> ForgeViewSummary {
    let dir_name = dir_path
        .as_str()
        .rsplit('/')
        .next()
        .unwrap_or(dir_path.as_str())
        .to_owned();
    match parse_forge_manifest(raw_text) {
        Ok(parsed) => {
            let data_file = parsed.data_file.as_deref().unwrap_or("data.json");
            let data_path = format!("{}/{}", dir_path.as_str(), data_file);
            let html_file = if parsed.renderer == "sandbox:html" {
                Some(parsed.html_file.as_deref().unwrap_or("view.html"))
            } else {
                parsed.html_file.as_deref()
            };
            let html_path = html_file.map(|name| format!("{}/{}", dir_path.as_str(), name));
            ForgeViewSummary {
                id: dir_path.as_str().to_owned(),
                title: parsed.title,
                description: parsed.description,
                renderer: parsed.renderer,
                kind: ForgeViewKind::Bundle,
                manifest_path: manifest_path.as_str().to_owned(),
                data_path: Some(data_path),
                html_path,
                valid: true,
                error: None,
            }
        }
        Err(err) => ForgeViewSummary {
            id: dir_path.as_str().to_owned(),
            title: dir_name,
            description: String::new(),
            renderer: "sandbox:html".into(),
            kind: ForgeViewKind::Bundle,
            manifest_path: manifest_path.as_str().to_owned(),
            data_path: Some(format!("{}/data.json", dir_path.as_str())),
            html_path: Some(format!("{}/view.html", dir_path.as_str())),
            valid: false,
            error: Some(err.to_string()),
        },
    }
}

/// 列出当前作品 `工作台/` 下所有受管的工作台视图（单文件 `.forge.json`/`.board.json` 与含 `forge.json` 的目录包）。
pub fn list_forge_views(root: &WorkRoot, manifest: &Manifest) -> Result<Vec<ForgeViewSummary>> {
    let wb_root = workbench_root_path(manifest)?;
    let entries = match root.list_directory_entries(&wb_root, false) {
        Ok(list) => list,
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };

    let mut views = Vec::new();
    for entry in entries {
        if entry.is_dir {
            let candidate = WorkPath::new(format!("{}/forge.json", entry.path.as_str()))?;
            match root.inspect_entry(&candidate) {
                Ok(meta) if !meta.is_dir => {
                    let summary = match read_text_and_hash(root, &candidate) {
                        Ok((raw, _, _)) => build_bundle_summary(&entry.path, &candidate, &raw),
                        Err(err) => ForgeViewSummary {
                            id: entry.path.as_str().to_owned(),
                            title: entry
                                .path
                                .as_str()
                                .rsplit('/')
                                .next()
                                .unwrap_or(entry.path.as_str())
                                .to_owned(),
                            description: String::new(),
                            renderer: "sandbox:html".into(),
                            kind: ForgeViewKind::Bundle,
                            manifest_path: candidate.as_str().to_owned(),
                            data_path: None,
                            html_path: None,
                            valid: false,
                            error: Some(err.to_string()),
                        },
                    };
                    views.push(summary);
                }
                Ok(_) => continue,
                Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => continue,
                Err(err) => return Err(err),
            }
        } else {
            let rel = entry.path.as_str();
            if !(has_suffix_ci(rel, ".forge.json") || has_suffix_ci(rel, ".board.json")) {
                continue;
            }
            let summary = match read_text_and_hash(root, &entry.path) {
                Ok((raw, _, _)) => build_file_summary(&entry.path, &raw),
                Err(err) => ForgeViewSummary {
                    id: rel.to_owned(),
                    title: file_stem_fallback(rel),
                    description: String::new(),
                    renderer: "builtin:graph".into(),
                    kind: ForgeViewKind::File,
                    manifest_path: rel.to_owned(),
                    data_path: None,
                    html_path: None,
                    valid: false,
                    error: Some(err.to_string()),
                },
            };
            views.push(summary);
        }
    }

    views.sort_by(|a, b| {
        comparison_key(&a.title)
            .cmp(&comparison_key(&b.title))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(views)
}

fn read_optional_bundle_asset(
    root: &WorkRoot,
    path_str: &str,
    default_text: &str,
) -> Result<(String, String)> {
    let wp = WorkPath::new(path_str)?;
    match root.inspect_entry(&wp) {
        Ok(entry) if !entry.is_dir => {
            let (text, _, hash) = read_text_and_hash(root, &wp)?;
            Ok((text, hash))
        }
        Ok(_) => Err(Error::InvalidPath(format!(
            "工作台附属路径不是文件：{path_str}"
        ))),
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => {
            Ok((default_text.to_owned(), String::new()))
        }
        Err(err) => Err(err),
    }
}

/// 读取单个工作台视图详情及原始文件文本和 BLAKE3 哈希。
pub fn load_forge_view(
    root: &WorkRoot,
    manifest: &Manifest,
    view_id: &str,
) -> Result<ForgeViewDetail> {
    let wp = WorkPath::new(view_id)?;
    if !is_inside_workbench(manifest, &wp)? {
        return Err(Error::InvalidPath(
            "工作台视图必须位于工作台目录内。".into(),
        ));
    }
    let meta = root.inspect_entry(&wp)?;
    if meta.is_dir {
        let manifest_wp = WorkPath::new(format!("{}/forge.json", wp.as_str()))?;
        let (manifest_raw, _, manifest_hash) = read_text_and_hash(root, &manifest_wp)?;
        let summary = build_bundle_summary(&wp, &manifest_wp, &manifest_raw);
        let (data_raw, data_hash) = if let Some(ref data_path) = summary.data_path {
            read_optional_bundle_asset(root, data_path, "{}\n")?
        } else {
            ("{}\n".to_owned(), String::new())
        };
        let (html_raw, html_hash) = if let Some(ref html_path) = summary.html_path {
            let (text, hash) = read_optional_bundle_asset(root, html_path, "")?;
            (Some(text), Some(hash))
        } else {
            (None, None)
        };
        Ok(ForgeViewDetail {
            summary,
            manifest_raw,
            manifest_hash,
            data_raw,
            data_hash,
            html_raw,
            html_hash,
        })
    } else {
        if classify_file(&wp, &manifest.groups) != FileKind::Board {
            return Err(Error::InvalidPath("目标不是受管工作台视图文件。".into()));
        }
        let (manifest_raw, _, manifest_hash) = read_text_and_hash(root, &wp)?;
        let summary = build_file_summary(&wp, &manifest_raw);
        let data_raw = match parse_forge_manifest(&manifest_raw) {
            Ok(parsed) => {
                let val = parsed.data.unwrap_or_else(|| Value::Object(Map::new()));
                let mut text = serde_json::to_string_pretty(&val)?;
                text.push('\n');
                text
            }
            Err(_) => manifest_raw.clone(),
        };
        Ok(ForgeViewDetail {
            summary,
            manifest_raw,
            manifest_hash: manifest_hash.clone(),
            data_raw,
            data_hash: manifest_hash,
            html_raw: None,
            html_hash: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work::{create_work, read_manifest};

    fn setup_work() -> (tempfile::TempDir, WorkRoot, Manifest) {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "测试作品", Vec::new()).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest = read_manifest(&dir).unwrap();
        (tmp, root, manifest)
    }

    #[test]
    fn lists_and_loads_forge_file_and_sandbox_bundle() {
        let (_tmp, root, manifest) = setup_work();
        let root = &root;
        let manifest = &manifest;

        assert!(list_forge_views(root, manifest).unwrap().is_empty());

        root.create_dir_all(&WorkPath::new("工作台/物品流转").unwrap())
            .unwrap();
        root.write(
            &WorkPath::new("工作台/宗门势力.forge.json").unwrap(),
            r#"{"schema":"zembla.forge/v1","title":"宗门势力","renderer":"builtin:graph","description":"记录主要宗门关系","data":{"nodes":[],"edges":[]}}"#.as_bytes(),
        )
        .unwrap();
        root.write(
            &WorkPath::new("工作台/物品流转/forge.json").unwrap(),
            r#"{"schema":"zembla.forge/v1","title":"物品流转","renderer":"sandbox:html","description":"重要道具流转界面","data_file":"data.json","html_file":"view.html"}"#.as_bytes(),
        )
        .unwrap();
        root.write(
            &WorkPath::new("工作台/物品流转/data.json").unwrap(),
            r#"{"summary":"更新后","items":[{"id":"x","title":"青铜钥匙"}]}"#.as_bytes(),
        )
        .unwrap();
        root.write(
            &WorkPath::new("工作台/物品流转/view.html").unwrap(),
            b"<!DOCTYPE html><html><body>ZemblaForge</body></html>",
        )
        .unwrap();

        let listed = list_forge_views(root, manifest).unwrap();
        assert_eq!(listed.len(), 2);

        let graph = load_forge_view(root, manifest, "工作台/宗门势力.forge.json").unwrap();
        assert_eq!(graph.summary.kind, ForgeViewKind::File);
        assert_eq!(graph.summary.renderer, "builtin:graph");
        assert!(graph.summary.valid);

        let sandbox = load_forge_view(root, manifest, "工作台/物品流转").unwrap();
        assert_eq!(sandbox.summary.kind, ForgeViewKind::Bundle);
        assert_eq!(sandbox.summary.renderer, "sandbox:html");
        assert!(sandbox.data_raw.contains("青铜钥匙"));
        assert!(
            sandbox
                .html_raw
                .as_deref()
                .unwrap_or("")
                .contains("ZemblaForge")
        );

        assert!(load_forge_view(root, manifest, "工作台").is_err());
        assert!(load_forge_view(root, manifest, "正文/第一章.md").is_err());
    }
}
