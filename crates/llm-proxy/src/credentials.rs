use crate::{Config, Error, Provider, Result};
use reqwest::Url;
use zeroize::Zeroizing;

#[cfg(windows)]
fn entry(endpoint: &Url, profile: Option<&str>) -> Result<keyring::Entry> {
    // 旧配置沿用原凭据名称。新配置按服务商和端点分别绑定。
    let service = profile.map_or_else(
        || "Zembla/Harness".to_owned(),
        |id| format!("Zembla/Harness/{id}"),
    );
    keyring::Entry::new(&service, endpoint.as_str())
        .map_err(|_| Error::Keyring("无法定位此端点的凭据。".into()))
}

pub(crate) fn read_key(endpoint: &Url, profile: Option<&str>) -> Result<Option<Zeroizing<String>>> {
    #[cfg(windows)]
    match entry(endpoint, profile)?.get_password() {
        Ok(password) => Ok(Some(Zeroizing::new(password))),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(Error::Keyring("无法读取此端点的凭据。".into())),
    }
    #[cfg(not(windows))]
    {
        let _ = (endpoint, profile);
        Ok(None)
    }
}

pub fn has_key(endpoint: &Url, profile: Option<&str>) -> Result<bool> {
    Ok(read_key(endpoint, profile)?.is_some())
}

pub fn save_key(
    provider: Provider,
    base_url: &str,
    key: String,
    profile: Option<&str>,
) -> Result<Url> {
    let key = Zeroizing::new(key);
    let endpoint = Config::endpoint_for(provider, base_url)?;
    let value = key.trim();
    if value.is_empty() || value.len() > 1024 || !value.bytes().all(|byte| byte.is_ascii_graphic())
    {
        return Err(Error::Auth("请输入有效的 API Key。".into()));
    }
    #[cfg(windows)]
    {
        entry(&endpoint, profile)?
            .set_password(value)
            .map_err(|_| Error::Keyring("无法保存此端点的凭据。".into()))?;
        Ok(endpoint)
    }
    #[cfg(not(windows))]
    {
        let _ = (endpoint, profile);
        Err(Error::Keyring("当前平台无法保存 Windows 凭据。".into()))
    }
}
