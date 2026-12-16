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

/// 作品级自定义助手显示名称（留空字段回退至全局设置或默认文学名）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AgentNames {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preference: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manuscript: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guide: Option<String>,
}

impl AgentNames {
    pub fn is_empty(&self) -> bool {
        self.preference.is_none()
            && self.manuscript.is_none()
            && self.outline.is_none()
            && self.entry.is_none()
            && self.board.is_none()
            && self.guide.is_none()
    }

    pub fn normalize_and_validate(self) -> crate::Result<Self> {
        Ok(Self {
            preference: normalize_agent_name(self.preference)?,
            manuscript: normalize_agent_name(self.manuscript)?,
            outline: normalize_agent_name(self.outline)?,
            entry: normalize_agent_name(self.entry)?,
            board: normalize_agent_name(self.board)?,
            guide: normalize_agent_name(self.guide)?,
        })
    }
}

fn normalize_agent_name(value: Option<String>) -> crate::Result<Option<String>> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > 32 || trimmed.chars().any(char::is_control) {
        return Err(crate::Error::Validate(
            "助手名称长度不能超过 32 个字符，且不能包含控制字符。".into(),
        ));
    }
    Ok(Some(trimmed.to_owned()))
}

/// 作品级 Agent 设置。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSettings {
    pub default_model: Option<String>,
    pub extra_instructions: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub names: Option<AgentNames>,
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
                names: None,
                extra: Map::new(),
            },
            extra: Map::new(),
        })
    }
}

/// 作品内文件的分类，对应数据库 `files.kind` 列。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileKind {
    Outline,
    Manuscript,
    Entry,
    Material,
    Guide,
    Board,
    Other,
}

impl FileKind {
    /// 数据库中存储的类型标识。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Outline => "outline",
            Self::Manuscript => "manuscript",
            Self::Entry => "entry",
            Self::Material => "material",
            Self::Guide => "guide",
            Self::Board => "board",
            Self::Other => "other",
        }
    }

    /// 从数据库中的类型标识还原。
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "outline" => Some(Self::Outline),
            "manuscript" => Some(Self::Manuscript),
            "entry" => Some(Self::Entry),
            "material" => Some(Self::Material),
            "guide" => Some(Self::Guide),
            "board" => Some(Self::Board),
            "other" => Some(Self::Other),
            _ => None,
        }
    }
}

/// 根据作品清单中的分组路径和文件扩展名判断文件分类。
pub fn classify_file(path: &crate::path::WorkPath, groups: &Groups) -> FileKind {
    let rel = path.as_str();
    let file_name = rel.rsplit('/').next().unwrap_or(rel);
    let is_md = ends_with_ascii_ci(file_name, ".md");
    let is_board = crate::forge::is_workbench_file_name(file_name);

    if is_md {
        if is_under_group(rel, &groups.outline) {
            return FileKind::Outline;
        }
        if is_under_group(rel, &groups.manuscript) {
            return FileKind::Manuscript;
        }
        if is_under_group(rel, &groups.entries) {
            return FileKind::Entry;
        }
        if is_under_group(rel, &groups.materials) || is_under_group(rel, &groups.inbox) {
            return FileKind::Material;
        }
        if is_under_group(rel, &groups.guides) {
            return FileKind::Guide;
        }
    } else if is_board && is_under_group(rel, &groups.workbench) {
        return FileKind::Board;
    }

    FileKind::Other
}

fn ends_with_ascii_ci(value: &str, suffix: &str) -> bool {
    let v_len = value.len();
    let s_len = suffix.len();
    v_len > s_len
        && value.is_char_boundary(v_len - s_len)
        && value[v_len - s_len..].eq_ignore_ascii_case(suffix)
}

fn is_under_group(path: &str, group: &str) -> bool {
    let group_segments: Vec<String> = group
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .map(crate::naming::comparison_key)
        .collect();
    if group_segments.is_empty() {
        return false;
    }
    let path_segments: Vec<String> = path.split('/').map(crate::naming::comparison_key).collect();
    path_segments.len() > group_segments.len()
        && path_segments[..group_segments.len()] == group_segments[..]
}

/// 校验层级定义，允许合法的空层级（空白作品状态）；非空时禁止重复或非小写英文 key、空名称或非法编号方式。
pub fn validate_levels(levels: &[LevelDef]) -> crate::Result<()> {
    if levels.is_empty() {
        return Ok(());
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
        assert!(validate_levels(&[]).is_ok());
        assert!(validate_levels(&[level()]).is_ok());
        assert!(validate_levels(&[level(), level()]).is_err());
        let mut invalid = level();
        invalid.key = "Chapter1".into();
        assert!(validate_levels(&[invalid]).is_err());
    }

    #[test]
    fn classifies_files_by_manifest_groups_and_extensions() {
        use crate::path::WorkPath;
        let groups = Groups::default();
        let cases = [
            ("大纲/_大纲.md", FileKind::Outline),
            ("大纲/01-雨季/01-雨夜.MD", FileKind::Outline),
            ("正文/01-雨季/01-雨夜.md", FileKind::Manuscript),
            ("设定/人物/林晚.md", FileKind::Entry),
            ("资料/灵感/01-碎片.md", FileKind::Material),
            ("资料/笔记/参考.md", FileKind::Material),
            ("指南/克制的文风/SKILL.md", FileKind::Guide),
            ("工作台/人物关系.board.json", FileKind::Board),
            ("工作台/人物关系.BOARD.JSON", FileKind::Board),
            ("工作台/物品流转.forge.json", FileKind::Board),
            ("工作台/时间线/forge.json", FileKind::Board),
            ("工作台/时间线/data.json", FileKind::Board),
            ("工作台/时间线/view.html", FileKind::Board),
            ("zembla.json", FileKind::Other),
            ("大纲/示意图.png", FileKind::Other),
            ("大纲扩展/误判.md", FileKind::Other),
            ("工作台/notes.json", FileKind::Other),
            (".md", FileKind::Other),
        ];
        for (path, expected) in cases {
            let wp = WorkPath::new(path).unwrap();
            assert_eq!(classify_file(&wp, &groups), expected, "{path}");
        }
    }

    #[test]
    fn classifies_files_with_custom_group_names() {
        use crate::path::WorkPath;
        let groups = Groups {
            outline: "Outline".into(),
            manuscript: "Drafts".into(),
            entries: "Wiki".into(),
            materials: "Refs".into(),
            inbox: "Inbox".into(),
            guides: "Skills".into(),
            workbench: "Boards".into(),
            extra: Map::new(),
        };
        assert_eq!(
            classify_file(&WorkPath::new("Inbox/idea.md").unwrap(), &groups),
            FileKind::Material
        );
        assert_eq!(
            classify_file(&WorkPath::new("Boards/plot.board.json").unwrap(), &groups),
            FileKind::Board
        );
        assert_eq!(
            classify_file(&WorkPath::new("大纲/旧.md").unwrap(), &groups),
            FileKind::Other
        );
    }

    #[test]
    fn validates_and_roundtrips_agent_names() {
        let cleaned = AgentNames {
            preference: Some("  Archivist  ".into()),
            manuscript: Some("   ".into()),
            outline: None,
            entry: Some("Chronicler".into()),
            board: None,
            guide: Some("Stylist".into()),
        }
        .normalize_and_validate()
        .unwrap();
        assert_eq!(cleaned.preference.as_deref(), Some("Archivist"));
        assert_eq!(cleaned.manuscript, None);
        assert_eq!(cleaned.entry.as_deref(), Some("Chronicler"));
        assert_eq!(cleaned.guide.as_deref(), Some("Stylist"));
        assert!(!cleaned.is_empty());
        assert!(AgentNames::default().is_empty());

        let too_long = AgentNames {
            manuscript: Some("a".repeat(33)),
            ..Default::default()
        };
        assert!(too_long.normalize_and_validate().is_err());

        let with_control = AgentNames {
            outline: Some("Arc\nNext".into()),
            ..Default::default()
        };
        assert!(with_control.normalize_and_validate().is_err());

        let mut manifest = Manifest::new(
            "雨城".into(),
            "id".into(),
            "2026-01-01T00:00:00Z".into(),
            vec![level()],
        )
        .unwrap();
        manifest.agent.names = Some(cleaned.clone());
        let json = serde_json::to_value(&manifest).unwrap();
        assert_eq!(json["agent"]["names"]["preference"], "Archivist");
        let parsed: Manifest = serde_json::from_value(json).unwrap();
        assert_eq!(parsed.agent.names, Some(cleaned));
    }
}
