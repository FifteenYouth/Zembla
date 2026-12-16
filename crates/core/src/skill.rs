//! 作品 Skill 树与全书综述元数据的纯领域模型、frontmatter 解析与默认模板（无 I/O）。

use crate::{Result, naming::validate_display_name, tree::frontmatter_mapping};
use serde::{Deserialize, Serialize};
use yaml_serde::{Mapping, Value};

/// Skill 树一级固定分支（对应四大内容/工作区子 Agent）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillBranch {
    Manuscript,
    Outline,
    Entry,
    Board,
}

impl SkillBranch {
    /// 按界面展示顺序排列的四个一级分支。
    pub const ALL: [Self; 4] = [Self::Manuscript, Self::Outline, Self::Entry, Self::Board];

    /// 位于 `指南/` 下的一级子目录名。
    pub const fn folder_name(self) -> &'static str {
        match self {
            Self::Manuscript => "正文",
            Self::Outline => "大纲",
            Self::Entry => "设定",
            Self::Board => "工作台",
        }
    }

    /// 对应的工作区与子 Agent 标识。
    pub const fn area_key(self) -> &'static str {
        match self {
            Self::Manuscript => "manuscript",
            Self::Outline => "outline",
            Self::Entry => "entry",
            Self::Board => "board",
        }
    }

    /// 界面与默认 Skill 的中文名称。
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Entry => "设定与资料",
            _ => self.folder_name(),
        }
    }

    /// 与侧边栏一级工作区一一对应的内置分支指南名称。
    pub const fn guidance_name(self) -> &'static str {
        match self {
            Self::Manuscript => "After Guidance",
            Self::Outline => "Vague Guidance",
            Self::Entry => "Before Guidance",
            Self::Board => "Forge Guidance",
        }
    }

    /// 按目录名匹配一级分支（忽略大小写与空白差异）。
    pub fn from_folder_name(name: &str) -> Option<Self> {
        let key = crate::naming::comparison_key(name);
        Self::ALL
            .into_iter()
            .find(|branch| crate::naming::comparison_key(branch.folder_name()) == key)
    }

    /// 按工作区标识匹配一级分支（兼容旧 `"material"` 别名归入 `Before`）。
    pub fn from_area_key(area: &str) -> Option<Self> {
        let lower = area.trim().to_ascii_lowercase();
        if lower == "material" {
            return Some(Self::Entry);
        }
        Self::ALL
            .into_iter()
            .find(|branch| branch.area_key() == lower)
    }
}

/// Skill 装配触发方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillTrigger {
    #[default]
    Always,
    Manual,
}

impl SkillTrigger {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Always => "always",
            Self::Manual => "manual",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "always" => Some(Self::Always),
            "manual" => Some(Self::Manual),
            _ => None,
        }
    }
}

/// 作品篇幅类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BookLength {
    Short,
    Novella,
    #[default]
    Long,
}

impl BookLength {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Short => "short",
            Self::Novella => "novella",
            Self::Long => "long",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "short" | "短篇" => Some(Self::Short),
            "novella" | "中篇" => Some(Self::Novella),
            "long" | "长篇" => Some(Self::Long),
            _ => None,
        }
    }
}

/// 根 Skill（`指南/SKILL.md`）承载的全书元数据。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct BookMeta {
    pub title: String,
    pub genre: String,
    pub style: String,
    pub length: BookLength,
    pub summary: String,
    pub audience: String,
}

/// 解析 `SKILL.md` 得到的元数据与正文。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSkillDocument {
    pub name: Option<String>,
    pub description: Option<String>,
    pub command: Option<String>,
    pub trigger: SkillTrigger,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub book_meta: BookMeta,
    pub body: String,
}

/// 写入 `SKILL.md` 时由上层传入的受管字段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillWriteFields<'a> {
    pub name: &'a str,
    pub description: &'a str,
    pub command: Option<&'a str>,
    pub trigger: SkillTrigger,
    pub enabled: bool,
    pub scope_paths: &'a [String],
    pub book_meta: Option<&'a BookMeta>,
}

/// 默认根 Skill 与一级分支模板。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DefaultSkillTemplate {
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTrigger,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
}

/// 将用户输入的命令名规范化为可用于 `/指令` 的安全 slug（不含前导 `/`）。
pub fn normalize_command_slug(raw: &str, fallback_name: &str) -> String {
    let cleaned = sanitize_command_chars(raw);
    let candidate = if cleaned.is_empty() {
        let fallback = sanitize_command_chars(fallback_name);
        if fallback.is_empty() {
            "skill".to_owned()
        } else {
            fallback
        }
    } else {
        cleaned
    };

    if candidate.eq_ignore_ascii_case("compact") {
        "compact-skill".to_owned()
    } else {
        candidate
    }
}

fn sanitize_command_chars(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches('/');
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in trimmed.chars() {
        if out.chars().count() >= 48 {
            break;
        }
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if ch.is_alphanumeric() || ch == '_' {
            out.push(ch);
            prev_dash = false;
        } else if (ch == '-' || ch.is_whitespace() || ch == '/' || ch == '\\' || ch == ':')
            && !out.is_empty()
            && !prev_dash
        {
            out.push('-');
            prev_dash = true;
        }
    }
    out.trim_matches(['-', '_']).to_owned()
}

/// 拆分 Markdown 头部的 frontmatter 与正文（LF 统一）。
pub fn split_skill_frontmatter(text: &str) -> (Option<Mapping>, String) {
    let normalized = text
        .strip_prefix('\u{feff}')
        .unwrap_or(text)
        .replace("\r\n", "\n");
    let mut lines = normalized.lines();
    let Some(first) = lines.next() else {
        return (None, String::new());
    };
    if first.trim_end_matches([' ', '\t']) != "---" {
        return (None, normalized.trim_start_matches('\n').to_owned());
    }

    let mut body_lines = Vec::new();
    let mut closed = false;
    for line in lines {
        if !closed {
            let trimmed = line.trim_end_matches([' ', '\t']);
            if trimmed == "---" || trimmed == "..." {
                closed = true;
            }
        } else {
            body_lines.push(line);
        }
    }

    if !closed {
        return (None, normalized);
    }

    let mapping = frontmatter_mapping(&normalized);
    let body = body_lines.join("\n").trim_start_matches('\n').to_owned();
    (mapping, body)
}

/// 解析单个 `SKILL.md` 的 frontmatter 与正文。
pub fn parse_skill_document(text: &str) -> ParsedSkillDocument {
    let (mapping, body) = split_skill_frontmatter(text);
    let Some(map) = mapping else {
        return ParsedSkillDocument {
            name: None,
            description: None,
            command: None,
            trigger: SkillTrigger::Always,
            enabled: true,
            scope_paths: Vec::new(),
            book_meta: BookMeta::default(),
            body,
        };
    };

    let text_field = |key: &str| {
        map.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    };

    let trigger = text_field("trigger")
        .and_then(|v| SkillTrigger::parse(&v))
        .unwrap_or(SkillTrigger::Always);
    let enabled = map.get("enabled").and_then(Value::as_bool).unwrap_or(true);

    let scope_paths = crate::tree::strings(map.get("scope_paths"));

    let book_meta = BookMeta {
        title: text_field("title").unwrap_or_default(),
        genre: text_field("genre").unwrap_or_default(),
        style: text_field("style").unwrap_or_default(),
        length: text_field("length")
            .and_then(|v| BookLength::parse(&v))
            .unwrap_or(BookLength::Long),
        summary: text_field("summary").unwrap_or_default(),
        audience: text_field("audience").unwrap_or_default(),
    };

    ParsedSkillDocument {
        name: text_field("name").or_else(|| {
            if !book_meta.title.is_empty() {
                Some(book_meta.title.clone())
            } else {
                None
            }
        }),
        description: text_field("description"),
        command: text_field("command"),
        trigger,
        enabled,
        scope_paths,
        book_meta,
        body,
    }
}

/// 序列化 `SKILL.md`，在保留未知 frontmatter 字段的同时更新受管字段。
pub fn serialize_skill_document(
    existing_raw: Option<&str>,
    fields: &SkillWriteFields<'_>,
    body: &str,
) -> Result<String> {
    let trimmed_name = fields.name.trim();
    validate_display_name(trimmed_name)?;

    if let Some(meta) = fields.book_meta {
        validate_display_name(&meta.title)?;
    }

    let mut map = existing_raw
        .and_then(frontmatter_mapping)
        .unwrap_or_default();

    set_or_remove_str(&mut map, "name", trimmed_name);
    set_or_remove_str(&mut map, "description", fields.description);

    match fields.command {
        Some(raw) => {
            let normalized_cmd = normalize_command_slug(raw, trimmed_name);
            set_or_remove_str(&mut map, "command", &normalized_cmd);
        }
        None => {
            map.remove("command");
        }
    }
    set_or_remove_str(&mut map, "trigger", fields.trigger.as_str());
    map.insert(Value::String("enabled".into()), Value::Bool(fields.enabled));

    let cleaned_scopes: Vec<Value> = fields
        .scope_paths
        .iter()
        .map(|s| s.trim().replace('\\', "/"))
        .filter(|s| !s.is_empty())
        .map(Value::String)
        .collect();
    if cleaned_scopes.is_empty() {
        map.remove("scope_paths");
    } else {
        map.insert(
            Value::String("scope_paths".into()),
            Value::Sequence(cleaned_scopes),
        );
    }

    if let Some(meta) = fields.book_meta {
        set_or_remove_str(&mut map, "title", meta.title.trim());
        set_or_remove_str(&mut map, "genre", &meta.genre);
        set_or_remove_str(&mut map, "style", &meta.style);
        set_or_remove_str(&mut map, "length", meta.length.as_str());
        set_or_remove_str(&mut map, "summary", &meta.summary);
        set_or_remove_str(&mut map, "audience", &meta.audience);
    }

    let yaml = yaml_serde::to_string(&Value::Mapping(map))
        .map_err(|err| crate::Error::Validate(format!("生成指南属性失败：{err}")))?;
    let yaml_body = yaml.trim_start_matches("---\n").trim_end_matches('\n');
    let body_lf = body.replace("\r\n", "\n");
    let body_trimmed = body_lf.trim_start_matches('\n').trim_end();

    if body_trimmed.is_empty() {
        Ok(format!("---\n{yaml_body}\n---\n"))
    } else {
        Ok(format!("---\n{yaml_body}\n---\n\n{body_trimmed}\n"))
    }
}

fn set_or_remove_str(map: &mut Mapping, key: &str, val: &str) {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        map.remove(key);
    } else {
        map.insert(Value::String(key.into()), Value::String(trimmed.into()));
    }
}

/// 生成作品根 Skill（`指南/SKILL.md`）的默认内容。
pub fn default_root_skill(work_title: &str) -> DefaultSkillTemplate {
    let title = if work_title.trim().is_empty() {
        "未命名作品"
    } else {
        work_title.trim()
    };
    DefaultSkillTemplate {
        name: "本书综述".into(),
        description: format!("《{title}》的全书创作总纲，所有助手共同遵守。"),
        command: String::new(),
        trigger: SkillTrigger::Always,
        enabled: true,
        scope_paths: Vec::new(),
        body: [
            format!("# 《{title}》全书综述"),
            String::new(),
            "## 叙事基调与核心母题".into(),
            "- 在此补充本书的核心主题、基调与美学追求，帮助各区域助手在写作与审稿时保持同一尺度。"
                .into(),
            String::new(),
            "## 全局禁区与约束".into(),
            "- 保持人物性格与世界观事实一致，未经作者确认不擅自更改既定设定。".into(),
            "- 正文描写优先服务于人物行动与情绪推进，避免空洞说教。".into(),
        ]
        .join("\n"),
    }
}

/// 生成四个一级领域分支的默认 Skill 内容（强制常驻，名称与侧边栏一一对应，无 `/指令`）。
pub fn default_branch_skill(branch: SkillBranch) -> DefaultSkillTemplate {
    match branch {
        SkillBranch::Manuscript => DefaultSkillTemplate {
            name: branch.guidance_name().into(),
            description: "约束正文（After）Quill 助手的叙事节奏、行文质感与改稿边界。".into(),
            command: String::new(),
            trigger: SkillTrigger::Always,
            enabled: true,
            scope_paths: Vec::new(),
            body: [
                "# After Guidance · 正文写作总纲",
                "",
                "- 贴合既定视角（POV）与时态，保持人物口吻与动作逻辑连贯。",
                "- 优先展示具体感官与行为细节，少用抽象总结替代情绪递进。",
                "- 润色与改稿尽量保持作者原有节奏与留白，尽量只调整需要改动的句子。",
            ]
            .join("\n"),
        },
        SkillBranch::Outline => DefaultSkillTemplate {
            name: branch.guidance_name().into(),
            description: "约束大纲（Vague）Arc 助手的情节推进、伏笔与节奏编排。".into(),
            command: String::new(),
            trigger: SkillTrigger::Always,
            enabled: true,
            scope_paths: Vec::new(),
            body: [
                "# Vague Guidance · 大纲编排总纲",
                "",
                "- 每一幕/每章大纲需明确人物目标、核心冲突与章末转折/钩子。",
                "- 调整章节顺序或删改支线时，同步检查前后因果链条与 `[[人物]]` 出场衔接。",
            ]
            .join("\n"),
        },
        SkillBranch::Entry => DefaultSkillTemplate {
            name: branch.guidance_name().into(),
            description:
                "约束设定与资料（Before）Lore 助手在人物、世界观卡整理及参考资料考据提炼上的口径。"
                    .into(),
            command: String::new(),
            trigger: SkillTrigger::Always,
            enabled: true,
            scope_paths: Vec::new(),
            body: [
                "# Before Guidance · 设定与资料总纲",
                "",
                "- 每张设定卡保持清晰的一句话概述与结构化正文，人物关系、组织规则与时间线变化需与既有设定卡交叉核对。",
                "- 总结或提炼参考资料时必须附上准确的资料路径或原始依据，不把猜测当事实；若在细则中限定了参考范围，检索与归纳应优先聚焦在指定目录或文件内。",
            ]
            .join("\n"),
        },
        SkillBranch::Board => DefaultSkillTemplate {
            name: branch.guidance_name().into(),
            description: "约束工作台（Forge）Atlas 助手在时间线分析、关系梳理与结构审视上的输出格式。"
                .into(),
            command: String::new(),
            trigger: SkillTrigger::Always,
            enabled: true,
            scope_paths: Vec::new(),
            body: [
                "# Forge Guidance · 工作台统筹总纲",
                "",
                "- 梳理人物关系、剧情线索与结构矛盾时，给出可定位到具体章节或设定卡的依据。",
                "- 结论以清晰列表或表格呈现，方便作者进一步调整大纲或设定。",
                "",
                "## 工作台底层文件规范（zembla.forge/v1）",
                "- 通用图表：`工作台/<视图名>.forge.json`，含 `schema: \"zembla.forge/v1\"`、`title`、`renderer`（`builtin:graph` / `builtin:timeline` / `builtin:matrix`）与结构化 `data`；节点可带 `ref`（如 `设定/人物/林晚.md` 或 `正文/01-抵达.md#L12`）实现点击直达。",
                "- 自定义 HTML 沙箱视图：`工作台/<视图名>/` 目录包，拆分为 `forge.json`（`renderer: \"sandbox:html\"`、`data_file: \"data.json\"`、`html_file: \"view.html\"`）、纯数据 `data.json` 与自包含界面 `view.html`；`view.html` 通过 `window.ZemblaForge`（`onInit`、`onData`、`navigate`、`proposeDataUpdate`、`askAtlas`）和 `--zembla-*` CSS 变量与微火主题和编辑器联动。",
            ]
            .join("\n"),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_slash_command_slugs_and_avoids_reserved_compact() {
        assert_eq!(
            normalize_command_slug("/Scene_Style 01", "场景"),
            "scene_style-01"
        );
        assert_eq!(normalize_command_slug("/服装描写", "服装"), "服装描写");
        assert_eq!(normalize_command_slug("   ", "克制文风"), "克制文风");
        assert_eq!(normalize_command_slug("/compact", "压缩"), "compact-skill");
        assert_eq!(normalize_command_slug("///", "   "), "skill");
    }

    #[test]
    fn serializes_and_parses_skill_roundtrip_preserving_unknown_fields() {
        let existing =
            "---\nname: 旧名称\ncustom_author_tag: 保留字段\nnested:\n  level: 2\n---\n\n旧正文\n";
        let meta = BookMeta {
            title: "雨城".into(),
            genre: "都市悬疑".into(),
            style: "克制冷峻".into(),
            length: BookLength::Long,
            summary: "雨夜旧书店引发的往事回溯。".into(),
            audience: "悬疑与文学小说读者".into(),
        };
        let scopes = vec!["资料/历史".to_owned(), "资料/建筑".to_owned()];
        let serialized = serialize_skill_document(
            Some(existing),
            &SkillWriteFields {
                name: "本书综述",
                description: "全书总纲",
                command: Some("/综述"),
                trigger: SkillTrigger::Always,
                enabled: true,
                scope_paths: &scopes,
                book_meta: Some(&meta),
            },
            "# 《雨城》综述\n\n第一条约束。",
        )
        .unwrap();

        assert!(serialized.contains("custom_author_tag: 保留字段"));
        let parsed = parse_skill_document(&serialized);
        assert_eq!(parsed.name.as_deref(), Some("本书综述"));
        assert_eq!(parsed.description.as_deref(), Some("全书总纲"));
        assert_eq!(parsed.command.as_deref(), Some("综述"));
        assert_eq!(parsed.trigger, SkillTrigger::Always);
        assert!(parsed.enabled);
        assert_eq!(parsed.scope_paths, scopes);
        assert_eq!(parsed.book_meta, meta);
        assert_eq!(parsed.body, "# 《雨城》综述\n\n第一条约束。");

        let without_cmd = serialize_skill_document(
            Some(&serialized),
            &SkillWriteFields {
                name: "After Guidance",
                description: "",
                command: None,
                trigger: SkillTrigger::Always,
                enabled: true,
                scope_paths: &[],
                book_meta: None,
            },
            "# 正文总纲",
        )
        .unwrap();
        let parsed_no_cmd = parse_skill_document(&without_cmd);
        assert_eq!(parsed_no_cmd.command, None);
    }

    #[test]
    fn maps_branches_consistently() {
        assert_eq!(SkillBranch::ALL.len(), 4);
        assert_eq!(
            SkillBranch::from_area_key("material"),
            Some(SkillBranch::Entry)
        );
        for branch in SkillBranch::ALL {
            assert_eq!(
                SkillBranch::from_folder_name(branch.folder_name()),
                Some(branch)
            );
            assert_eq!(SkillBranch::from_area_key(branch.area_key()), Some(branch));
            assert!(default_branch_skill(branch).command.is_empty());
            assert_eq!(default_branch_skill(branch).name, branch.guidance_name());
        }
        let root_tmpl = default_root_skill("雨城");
        assert!(root_tmpl.command.is_empty());
        assert_eq!(root_tmpl.trigger, SkillTrigger::Always);
        assert!(root_tmpl.enabled);
    }
}
