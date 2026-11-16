//! 作品清单的纯数据模型，不访问磁盘。
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// 新作品的默认分组目录名。
pub const GROUPS: [&str; 6] = ["大纲", "正文", "设定", "资料", "指南", "工作台"];

/// 格式 v1 的作品清单。未知字段保留，避免旧版本丢弃新版本的数据。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: String,
    pub format_version: u32,
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub groups: Groups,
    pub levels: Vec<LevelDef>,
    pub agent: AgentSettings,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// 可配置的作品分组路径。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Groups {
    pub outline: String,
    pub manuscript: String,
    pub entries: String,
    pub materials: String,
    pub inbox: String,
    pub guides: String,
    pub workbench: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
impl Default for Groups {
    fn default() -> Self {
        Self {
            outline: GROUPS[0].into(),
            manuscript: GROUPS[1].into(),
            entries: GROUPS[2].into(),
            materials: GROUPS[3].into(),
            inbox: "资料/灵感".into(),
            guides: GROUPS[4].into(),
            workbench: GROUPS[5].into(),
            extra: Map::new(),
        }
    }
}

/// 一个大纲层级；最后一层表示章。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelDef {
    pub key: String,
    pub name: String,
    pub numbering: String,
    pub style: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// 作品级 Agent 设置。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSettings {
    pub default_model: Option<String>,
    pub extra_instructions: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Manifest {
    /// 为新作品生成 ULID。
    pub fn new_id() -> String {
        ulid::Ulid::generate().to_string()
    }

    /// 新建清单；ID 和时间由调用方提供。
    pub fn new(
        title: String,
        id: String,
        created_at: String,
        levels: Vec<LevelDef>,
    ) -> crate::Result<Self> {
        crate::naming::validate_display_name(&title)?;
        validate_levels(&levels)?;
        Ok(Self {
            format: "zembla-work".into(),
            format_version: 1,
            id,
            title,
            created_at,
            groups: Groups::default(),
            levels,
            agent: AgentSettings {
                default_model: None,
                extra_instructions: String::new(),
                extra: Map::new(),
            },
            extra: Map::new(),
        })
    }
}

/// 校验新建时的层级定义，禁止空层级、重复或非小写英文 key。
pub fn validate_levels(levels: &[LevelDef]) -> crate::Result<()> {
    if levels.is_empty() {
        return Err(crate::Error::Validate("至少需要一个大纲层级".into()));
    }
    let mut keys = std::collections::HashSet::new();
    for level in levels {
        if level.key.is_empty()
            || !level.key.bytes().all(|b| b.is_ascii_lowercase())
            || !keys.insert(&level.key)
        {
            return Err(crate::Error::Validate(
                "层级标识须为不重复的小写英文字母".into(),
            ));
        }
        if level.name.trim().is_empty() {
            return Err(crate::Error::Validate("层级名称不能为空".into()));
        }
        if !matches!(level.numbering.as_str(), "global" | "local" | "none")
            || !matches!(level.style.as_str(), "chinese" | "arabic" | "roman")
        {
            return Err(crate::Error::Validate("层级编号方式不合法".into()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn level() -> LevelDef {
        LevelDef {
            key: "chapter".into(),
            name: "章".into(),
            numbering: "global".into(),
            style: "chinese".into(),
            extra: Map::new(),
        }
    }
    #[test]
    fn manifest_roundtrip_preserves_unknown_fields_in_all_objects() {
        let mut value = serde_json::to_value(
            Manifest::new(
                "雨城".into(),
                "id".into(),
                "2026-01-01T00:00:00Z".into(),
                vec![level()],
            )
            .unwrap(),
        )
        .unwrap();
        value["future"] = serde_json::json!({"a": 1});
        value["groups"]["future"] = serde_json::json!(["自定义"]);
        value["levels"][0]["future"] = serde_json::json!(true);
        value["agent"]["future"] = serde_json::json!(42);
        let manifest: Manifest = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(manifest).unwrap(), value);
    }
    #[test]
    fn validates_levels() {
        assert!(validate_levels(&[]).is_err());
        assert!(validate_levels(&[level()]).is_ok());
        assert!(validate_levels(&[level(), level()]).is_err());
        let mut invalid = level();
        invalid.key = "Chapter1".into();
        assert!(validate_levels(&[invalid]).is_err());
    }
}
