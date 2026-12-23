//! 全局设置中的最近作品列表，与作品文件本身无关。
//! 调用方须提供受控的应用配置目录，并保证同一设置文件只由一个 SettingsStore 写入。
use crate::{Error, Result, atomic_write};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};
use zembla_core::agent_profile::{
    AgentMemoryMode, AgentProfileTarget, AgentProfilesBundle, AgentSouls, MemoryWriteOp,
    apply_memory_operation, normalize_profile_markdown,
};

const MAX_RECENT: usize = 20;
const MAX_AGENT_PERMISSIONS: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentWork {
    pub id: String,
    pub title: String,
    /// 由调用方确认并规范化的作品路径。
    pub path: String,
    /// 保留其他版本附加的字段。
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// 把 settings.json 中的其他设置保留在原始 JSON 对象中。
#[derive(Debug)]
pub struct SettingsStore {
    path: PathBuf,
    guard: Mutex<()>,
}

impl SettingsStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            guard: Mutex::new(()),
        }
    }

    pub fn agent_request_log_enabled(&self) -> Result<bool> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        Ok(agent_request_logging(&read_settings(&self.path)?))
    }

    pub fn save_agent_request_log(
        &self,
        local_data: &Path,
        meta: &crate::request_log::RequestLogMeta,
        redacted_trace: &impl Serialize,
    ) -> Result<()> {
        // Re-check before archiving and release the settings lock before any
        // large serialization or disk write, so logging cannot delay chat.
        if self.agent_request_log_enabled()? {
            crate::request_log::write(local_data, meta, redacted_trace)?;
        }
        Ok(())
    }

    pub fn recent_works(&self) -> Result<Vec<RecentWork>> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let settings = read_settings(&self.path)?;
        parse_recent(&settings)
    }

    pub(crate) fn remove_recycled(&self, id: &str, path: &str) -> Result<()> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        let mut recent = parse_recent(&settings)?;
        recent.retain(|entry| entry.path != path || entry.id != id);
        settings.insert("recentWorks".into(), serde_json::to_value(recent)?);
        write_settings(&self.path, &settings)
    }

    pub fn desktop<T: serde::de::DeserializeOwned + Default>(&self) -> Result<T> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        match read_settings(&self.path)?.remove("desktop") {
            Some(value) => Ok(serde_json::from_value(value)?),
            None => Ok(T::default()),
        }
    }

    pub fn set_desktop(&self, value: &impl Serialize) -> Result<()> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        let next = serde_json::to_value(value)?;
        let desktop = settings
            .entry("desktop")
            .or_insert_with(|| Value::Object(Map::new()));
        let object = desktop
            .as_object_mut()
            .ok_or_else(|| Error::InvalidPath("偏好设置格式无效".into()))?;
        object.extend(serde_json::from_value::<Map<String, Value>>(next)?);
        write_settings(&self.path, &settings)
    }

    pub fn save_position(&self, id: &str, path: &str, position: Value) -> Result<()> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        let mut recent = parse_recent(&settings)?;
        if let Some(work) = recent
            .iter_mut()
            .find(|item| item.id == id && item.path == path)
        {
            work.extra.insert("position".into(), position);
            settings.insert("recentWorks".into(), serde_json::to_value(recent)?);
            write_settings(&self.path, &settings)?;
        }
        Ok(())
    }

    pub fn theme(&self) -> Result<Option<String>> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        Ok(read_settings(&self.path)?
            .get("uiTheme")
            .and_then(Value::as_str)
            .map(str::to_owned))
    }

    pub fn set_theme(&self, theme: &str) -> Result<()> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        settings.insert("uiTheme".into(), Value::String(theme.into()));
        write_settings(&self.path, &settings)
    }

    pub fn agent_permissions(&self) -> Result<std::collections::BTreeMap<String, String>> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut out = std::collections::BTreeMap::new();
        if let Some(map) = read_settings(&self.path)?
            .get("agentPermissions")
            .and_then(Value::as_object)
        {
            for (k, v) in map {
                if let Some(mode) = v.as_str()
                    && matches!(mode, "strict" | "auto" | "full")
                {
                    out.insert(k.clone(), mode.to_owned());
                }
            }
        }
        Ok(out)
    }

    pub fn set_agent_permission(
        &self,
        work_id: &str,
        area: &str,
        session_id: Option<&str>,
        mode: &str,
        set_default: bool,
    ) -> Result<()> {
        if !matches!(mode, "strict" | "auto" | "full") {
            return Err(Error::InvalidPath("未知的权限模式。".into()));
        }
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        let entry = settings
            .entry("agentPermissions")
            .or_insert_with(|| Value::Object(Map::new()));
        let map = entry
            .as_object_mut()
            .ok_or_else(|| Error::InvalidPath("权限偏好格式无效".into()))?;
        if let Some(sid) = session_id.filter(|s| !s.is_empty()) {
            let key = serde_json::to_string(&[work_id, area, sid])?;
            map.insert(key, Value::String(mode.into()));
        }
        if set_default {
            let key = serde_json::to_string(&[work_id])?;
            map.insert(key, Value::String(mode.into()));
        }
        if map.len() > MAX_AGENT_PERMISSIONS {
            let excess = map.len() - MAX_AGENT_PERMISSIONS;
            let session_keys: Vec<String> = map
                .keys()
                .filter(|k| {
                    serde_json::from_str::<Vec<String>>(k)
                        .map(|parts| parts.len() == 3)
                        .unwrap_or(false)
                })
                .take(excess)
                .cloned()
                .collect();
            for key in session_keys {
                map.remove(&key);
            }
        }
        write_settings(&self.path, &settings)
    }

    pub fn harness_config(&self) -> Result<Option<Value>> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        Ok(read_settings(&self.path)?.remove("harness"))
    }

    pub fn update_harness_config<E: From<Error>>(
        &self,
        update: impl FnOnce(Option<Value>) -> std::result::Result<Value, E>,
    ) -> std::result::Result<(), E> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        let updated = update(settings.remove("harness"))?;
        settings.insert("harness".into(), updated);
        Ok(write_settings(&self.path, &settings)?)
    }

    pub fn web_search_config(&self) -> Result<Option<Value>> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        Ok(read_settings(&self.path)?.remove("webSearch"))
    }

    pub fn set_web_search_config(&self, value: Value) -> Result<()> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        settings.insert("webSearch".into(), value);
        write_settings(&self.path, &settings)
    }

    pub fn agent_names(&self) -> Result<zembla_core::work::AgentNames> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        match read_settings(&self.path)?.remove("agentNames") {
            Some(value) => Ok(serde_json::from_value(value)?),
            None => Ok(zembla_core::work::AgentNames::default()),
        }
    }

    pub fn set_agent_names(&self, names: &zembla_core::work::AgentNames) -> Result<()> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        if names.is_empty() {
            settings.remove("agentNames");
        } else {
            settings.insert("agentNames".into(), serde_json::to_value(names)?);
        }
        write_settings(&self.path, &settings)
    }

    pub fn agent_memory_mode(&self) -> Result<AgentMemoryMode> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        read_memory_mode(&read_settings(&self.path)?)
    }

    pub fn set_agent_memory_mode(&self, mode: AgentMemoryMode) -> Result<AgentProfilesBundle> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        settings.insert("agentMemoryMode".into(), serde_json::to_value(mode)?);
        write_settings(&self.path, &settings)?;
        read_agent_profiles_bundle(&self.path, &settings)
    }

    pub fn agent_profiles(&self) -> Result<AgentProfilesBundle> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let settings = read_settings(&self.path)?;
        read_agent_profiles_bundle(&self.path, &settings)
    }

    pub fn save_agent_profile(
        &self,
        target: AgentProfileTarget,
        content: &str,
    ) -> Result<AgentProfilesBundle> {
        let normalized = normalize_profile_markdown(content)?;
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let target_path = agent_profile_path(&self.path, target);
        write_agent_profile(&target_path, normalized.as_bytes())?;
        let settings = read_settings(&self.path)?;
        read_agent_profiles_bundle(&self.path, &settings)
    }

    pub fn update_agent_memory(
        &self,
        target: AgentProfileTarget,
        op: MemoryWriteOp,
        content: &str,
    ) -> Result<AgentProfilesBundle> {
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let target_path = agent_profile_path(&self.path, target);
        let existing = read_optional_profile(&target_path)?;
        let updated = apply_memory_operation(&existing, op, content)?;
        write_agent_profile(&target_path, updated.as_bytes())?;
        let settings = read_settings(&self.path)?;
        read_agent_profiles_bundle(&self.path, &settings)
    }

    /// 在成功打开作品后登记；按提供的规范路径去重，不以 id 去重。
    /// 即使 ID 相同，不同路径也保留，供后续识别复制的作品。
    pub fn record_opened(&self, mut work: RecentWork) -> Result<()> {
        if work.id.is_empty() || work.path.is_empty() || work.title.is_empty() {
            return Err(Error::InvalidPath("最近作品信息不完整".into()));
        }
        let _guard = self
            .guard
            .lock()
            .map_err(|_| Error::InvalidPath("设置正忙，请重试".into()))?;
        let mut settings = read_settings(&self.path)?;
        let mut recent = parse_recent(&settings)?;
        if let Some(previous) = recent.iter().find(|entry| entry.path == work.path) {
            for (key, value) in &previous.extra {
                work.extra
                    .entry(key.clone())
                    .or_insert_with(|| value.clone());
            }
        }
        recent.retain(|entry| entry.path != work.path);
        recent.insert(0, work);
        recent.truncate(MAX_RECENT);
        settings.insert("recentWorks".into(), serde_json::to_value(recent)?);
        write_settings(&self.path, &settings)
    }
}

fn write_settings(path: &Path, settings: &Map<String, Value>) -> Result<()> {
    let mut bytes = serde_json::to_vec_pretty(settings)?;
    bytes.push(b'\n');
    atomic_write(path, &bytes)
}

fn agent_request_logging(settings: &Map<String, Value>) -> bool {
    settings
        .get("desktop")
        .and_then(|value| value.get("agent_request_logs"))
        .and_then(Value::as_bool)
        == Some(true)
}

fn read_settings(path: &Path) -> Result<Map<String, Value>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(err) => return Err(err.into()),
    };
    let value: Value = serde_json::from_slice(&bytes)?;
    value
        .as_object()
        .cloned()
        .ok_or_else(|| Error::InvalidPath("设置文件格式有误，未对其进行修改".into()))
}
fn parse_recent(settings: &Map<String, Value>) -> Result<Vec<RecentWork>> {
    match settings.get("recentWorks") {
        None => Ok(Vec::new()),
        Some(value) => Ok(serde_json::from_value(value.clone())?),
    }
}

fn agent_profile_path(settings_path: &Path, target: AgentProfileTarget) -> PathBuf {
    settings_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("agents")
        .join(target.file_name())
}

fn write_agent_profile(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    atomic_write(path, bytes)
}

fn read_memory_mode(settings: &Map<String, Value>) -> Result<AgentMemoryMode> {
    match settings.get("agentMemoryMode") {
        None => Ok(AgentMemoryMode::Passive),
        Some(value) => Ok(serde_json::from_value(value.clone())?),
    }
}

fn read_optional_profile(path: &Path) -> Result<String> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(content),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(String::new()),
        Err(err) => Err(err.into()),
    }
}

fn read_agent_profiles_bundle(
    settings_path: &Path,
    settings: &Map<String, Value>,
) -> Result<AgentProfilesBundle> {
    let memory_mode = read_memory_mode(settings)?;
    let user_profile =
        read_optional_profile(&agent_profile_path(settings_path, AgentProfileTarget::User))?;
    let mut souls = AgentSouls::default();
    for target in AgentProfileTarget::ALL {
        if target == AgentProfileTarget::User {
            continue;
        }
        let content = read_optional_profile(&agent_profile_path(settings_path, target))?;
        souls.set(target, content);
    }
    Ok(AgentProfilesBundle {
        memory_mode,
        user_profile,
        souls,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn preferences_and_cursor_preserve_other_settings_and_same_id_copies() {
        let dir = tempfile::tempdir().unwrap();
        let settings = SettingsStore::new(dir.path().join("settings.json"));
        settings.set_theme("ember").unwrap();
        settings.record_opened(entry(1)).unwrap();
        let mut copy = entry(1);
        copy.path = "/other".into();
        settings.record_opened(copy).unwrap();
        settings
            .set_desktop(&json!({"font_size":17,"extra":true}))
            .unwrap();
        settings.set_desktop(&json!({"font_size":22})).unwrap();
        assert_eq!(
            settings.desktop::<Value>().unwrap(),
            json!({"font_size":22,"extra":true})
        );
        let pos = json!({"file":"正文/一.md","offset":17});
        let original = entry(1);
        settings
            .save_position(&original.id, &original.path, pos.clone())
            .unwrap();
        let works = settings.recent_works().unwrap();
        assert_eq!(works[1].extra["position"], pos);
        assert!(!works[0].extra.contains_key("position"));
        assert_eq!(settings.theme().unwrap().as_deref(), Some("ember"));
    }
    fn entry(i: usize) -> RecentWork {
        RecentWork {
            id: format!("{i}"),
            title: format!("作品{i}"),
            path: format!("/works/{i}"),
            extra: Map::new(),
        }
    }
    #[test]
    fn theme_survives_reopen_and_preserves_profiles_and_recent_works() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        let settings = SettingsStore::new(&path);
        settings.record_opened(entry(1)).unwrap();
        settings
            .update_harness_config::<Error>(|_| Ok(json!({"profiles": []})))
            .unwrap();
        assert_eq!(settings.theme().unwrap(), None);
        settings.set_theme("iris").unwrap();
        let reopened = SettingsStore::new(path);
        assert_eq!(reopened.theme().unwrap().as_deref(), Some("iris"));
        assert_eq!(reopened.recent_works().unwrap(), vec![entry(1)]);
        assert_eq!(
            reopened.harness_config().unwrap(),
            Some(json!({"profiles": []}))
        );
        reopened
            .set_web_search_config(json!({"provider": "tavily", "enabled": true}))
            .unwrap();
        assert_eq!(
            reopened.web_search_config().unwrap(),
            Some(json!({"provider": "tavily", "enabled": true}))
        );
    }

    #[test]
    fn preserves_other_settings_and_keeps_recent_order() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        fs::write(&path, br#"{"theme":"paper","future":{"keep":true}}"#).unwrap();
        let settings = SettingsStore::new(&path);
        for i in 0..22 {
            settings.record_opened(entry(i)).unwrap();
        }
        settings.record_opened(entry(3)).unwrap();
        let list = settings.recent_works().unwrap();
        assert_eq!(list.len(), 20);
        assert_eq!(list[0], entry(3));
        assert_eq!(list.iter().filter(|w| w.path == entry(3).path).count(), 1);
        let all: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(all["theme"], json!("paper"));
        assert_eq!(all["future"]["keep"], json!(true));
    }
    #[test]
    fn duplicated_id_at_different_paths_is_not_silently_removed() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let first = entry(1);
        let mut copy = first.clone();
        copy.path = "/copies/book".into();
        settings.record_opened(first).unwrap();
        settings.record_opened(copy).unwrap();
        assert_eq!(settings.recent_works().unwrap().len(), 2);
    }
    #[test]
    fn reopening_preserves_unknown_record_fields() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut old = entry(1);
        old.extra.insert("futureFlag".into(), json!(true));
        settings.record_opened(old).unwrap();
        let mut updated = entry(1);
        updated.title = "新标题".into();
        settings.record_opened(updated).unwrap();
        let list = settings.recent_works().unwrap();
        assert_eq!(list[0].title, "新标题");
        assert_eq!(list[0].extra["futureFlag"], json!(true));
    }
    #[test]
    fn corrupt_settings_are_not_overwritten() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        fs::write(&path, b"broken").unwrap();
        let settings = SettingsStore::new(&path);
        assert!(settings.record_opened(entry(1)).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"broken");
    }

    #[test]
    fn agent_names_roundtrip_and_clear_without_disturbing_other_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        let settings = SettingsStore::new(&path);
        settings.set_theme("bamboo").unwrap();

        let custom = zembla_core::work::AgentNames {
            manuscript: Some("Scribe".into()),
            guide: Some("Stylist".into()),
            ..Default::default()
        };
        settings.set_agent_names(&custom).unwrap();
        assert_eq!(settings.agent_names().unwrap(), custom);
        assert_eq!(settings.theme().unwrap().as_deref(), Some("bamboo"));

        settings
            .set_agent_names(&zembla_core::work::AgentNames::default())
            .unwrap();
        assert_eq!(
            settings.agent_names().unwrap(),
            zembla_core::work::AgentNames::default()
        );
        let raw: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(raw.get("agentNames").is_none());
        assert_eq!(raw["uiTheme"], json!("bamboo"));
    }

    #[test]
    fn agent_profiles_and_memory_mode_persist_in_app_config_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        let settings = SettingsStore::new(&path);

        let initial = settings.agent_profiles().unwrap();
        assert_eq!(initial.memory_mode, AgentMemoryMode::Passive);
        assert!(initial.user_profile.is_empty());
        assert!(initial.souls.manuscript.is_empty());

        let switched = settings
            .set_agent_memory_mode(AgentMemoryMode::Proactive)
            .unwrap();
        assert_eq!(switched.memory_mode, AgentMemoryMode::Proactive);

        let saved_user = settings
            .save_agent_profile(AgentProfileTarget::User, "# 作者习惯\n- 不喜欢套话\r\n")
            .unwrap();
        assert_eq!(saved_user.user_profile, "# 作者习惯\n- 不喜欢套话\n");

        let updated_soul = settings
            .update_agent_memory(
                AgentProfileTarget::Manuscript,
                MemoryWriteOp::Append,
                "先列最关键的 3 个问题再动手改",
            )
            .unwrap();
        assert_eq!(
            updated_soul.souls.manuscript,
            "## 动态记忆\n\n- 先列最关键的 3 个问题再动手改\n"
        );

        let replaced_soul = settings
            .update_agent_memory(
                AgentProfileTarget::Manuscript,
                MemoryWriteOp::Replace,
                "# Quill 准则\n- 严守人物口吻\n",
            )
            .unwrap();
        assert_eq!(
            replaced_soul.souls.manuscript,
            "# Quill 准则\n- 严守人物口吻\n"
        );

        let free_mode = settings
            .set_agent_memory_mode(AgentMemoryMode::Free)
            .unwrap();
        assert_eq!(free_mode.memory_mode, AgentMemoryMode::Free);
        assert!(tmp.path().join("agents").join("user.md").exists());
        assert!(tmp.path().join("agents").join("manuscript.md").exists());
    }

    #[test]
    fn agent_permissions_persist_across_reopen_and_reject_invalid_modes() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        let settings = SettingsStore::new(&path);
        settings.set_theme("bamboo").unwrap();
        assert!(settings.agent_permissions().unwrap().is_empty());
        assert!(
            settings
                .set_agent_permission("w1", "manuscript", Some("s1"), "unsafe", true)
                .is_err()
        );
        settings
            .set_agent_permission("w1", "manuscript", Some("s1"), "full", true)
            .unwrap();
        settings
            .set_agent_permission("w1", "manuscript", Some("s2"), "auto", false)
            .unwrap();
        let reopened = SettingsStore::new(path);
        assert_eq!(reopened.theme().unwrap().as_deref(), Some("bamboo"));
        let perms = reopened.agent_permissions().unwrap();
        assert_eq!(perms.get(r#"["w1"]"#).map(String::as_str), Some("full"));
        assert_eq!(
            perms.get(r#"["w1","manuscript","s1"]"#).map(String::as_str),
            Some("full")
        );
        assert_eq!(
            perms.get(r#"["w1","manuscript","s2"]"#).map(String::as_str),
            Some("auto")
        );
    }
}
