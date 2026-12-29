//! Forge 工作台视图规范（`zembla.forge/v1`）：渲染器解析与目录包校验（无 I/O）。

use crate::{Error, Result, naming::validate_display_name};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Forge 视图清单格式标识。
pub const FORGE_SCHEMA_V1: &str = "zembla.forge/v1";

/// 单个工作台文件（`.forge.json` / `data.json` / `view.html`）的最大字节数（512 KiB）。
pub const MAX_FORGE_FILE_BYTES: usize = 512 * 1024;

/// 判断文件名是否属于 `工作台/` 目录下受管的工作台视图或沙箱文件（忽略大小写）。
pub fn is_workbench_file_name(file_name: &str) -> bool {
    let trimmed = file_name.trim();
    if trimmed.is_empty() {
        return false;
    }
    has_nonempty_stem_suffix(trimmed, ".forge.json")
        || has_nonempty_stem_suffix(trimmed, ".board.json")
        || trimmed.eq_ignore_ascii_case("forge.json")
        || trimmed.eq_ignore_ascii_case("data.json")
        || trimmed.eq_ignore_ascii_case("view.html")
}

fn has_nonempty_stem_suffix(value: &str, suffix: &str) -> bool {
    let v_len = value.len();
    let s_len = suffix.len();
    v_len > s_len
        && value.is_char_boundary(v_len - s_len)
        && value[v_len - s_len..].eq_ignore_ascii_case(suffix)
}

/// 校验并提取受管工作台文件主干名称，供 `propose_create_file` 校验使用。
pub fn validate_workbench_file_name(file_name: &str) -> Result<&str> {
    let trimmed = file_name.trim();
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err(Error::InvalidPath("请输入独立的工作台文件名。".into()));
    }
    if !is_workbench_file_name(trimmed) {
        return Err(Error::InvalidPath(
            "工作台文件须为 *.forge.json、*.board.json、forge.json、data.json 或 view.html。"
                .into(),
        ));
    }
    if has_nonempty_stem_suffix(trimmed, ".forge.json") {
        validate_display_name(&trimmed[..trimmed.len() - ".forge.json".len()])?;
    } else if has_nonempty_stem_suffix(trimmed, ".board.json") {
        validate_display_name(&trimmed[..trimmed.len() - ".board.json".len()])?;
    }
    Ok(trimmed)
}

/// Forge 视图声明的渲染器类型。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ForgeRendererKind {
    Builtin(String),
    SandboxHtml,
    Plugin {
        plugin_id: String,
        view_type: String,
    },
}

impl ForgeRendererKind {
    /// 解析 `builtin:<slug>`、`sandbox:html` 或 `plugin:<id>/<view>`。
    pub fn parse(raw: &str) -> Result<Self> {
        let trimmed = raw.trim();
        if trimmed == "sandbox:html" {
            return Ok(Self::SandboxHtml);
        }
        if let Some(slug) = trimmed.strip_prefix("builtin:") {
            if !is_safe_token(slug) {
                return Err(Error::Validate(format!("无效的内置渲染器标识：{trimmed}")));
            }
            return Ok(Self::Builtin(slug.to_owned()));
        }
        if let Some(rest) = trimmed.strip_prefix("plugin:") {
            let Some((plugin_id, view_type)) = rest.split_once('/') else {
                return Err(Error::Validate(format!(
                    "插件渲染器必须形如 plugin:<插件ID>/<视图类型>：{trimmed}"
                )));
            };
            if !is_safe_token(plugin_id) || !is_safe_token(view_type) {
                return Err(Error::Validate(format!("无效的插件渲染器标识：{trimmed}")));
            }
            return Ok(Self::Plugin {
                plugin_id: plugin_id.to_owned(),
                view_type: view_type.to_owned(),
            });
        }
        Err(Error::Validate(format!(
            "不支持的工作台渲染器类型：{trimmed}"
        )))
    }

    pub fn as_string(&self) -> String {
        match self {
            Self::Builtin(slug) => format!("builtin:{slug}"),
            Self::SandboxHtml => "sandbox:html".into(),
            Self::Plugin {
                plugin_id,
                view_type,
            } => format!("plugin:{plugin_id}/{view_type}"),
        }
    }
}

fn is_safe_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// `.forge.json` / `forge.json` 清单结构。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ForgeManifest {
    pub schema: String,
    pub title: String,
    pub renderer: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html_file: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// 校验目录包内引用的单层相对文件名，拒绝任何路径穿越。
pub fn validate_bundle_file_name(name: &str) -> Result<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.chars().any(char::is_control)
    {
        return Err(Error::InvalidPath(format!(
            "目录包附属文件名不合法：{name}"
        )));
    }
    Ok(trimmed)
}

/// 解析并校验工作台视图清单（支持前导 UTF-8 BOM）。
pub fn parse_forge_manifest(raw: &str) -> Result<ForgeManifest> {
    let cleaned = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    if cleaned.len() > MAX_FORGE_FILE_BYTES {
        return Err(Error::Validate(format!(
            "工作台文件超过上限（{} KiB）",
            MAX_FORGE_FILE_BYTES / 1024
        )));
    }
    let manifest: ForgeManifest = serde_json::from_str(cleaned)
        .map_err(|err| Error::Validate(format!("工作台 JSON 解析失败：{err}")))?;
    if manifest.schema != FORGE_SCHEMA_V1 {
        return Err(Error::Validate(format!(
            "工作台 schema 须为 {FORGE_SCHEMA_V1}（当前为 {}）",
            manifest.schema
        )));
    }
    validate_display_name(&manifest.title)?;
    ForgeRendererKind::parse(&manifest.renderer)?;
    if let Some(ref data_file) = manifest.data_file {
        validate_bundle_file_name(data_file)?;
    }
    if let Some(ref html_file) = manifest.html_file {
        validate_bundle_file_name(html_file)?;
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn recognizes_workbench_file_names_case_insensitively() {
        assert!(is_workbench_file_name("人物关系.forge.json"));
        assert!(is_workbench_file_name("线索.FORGE.JSON"));
        assert!(is_workbench_file_name("旧版.board.json"));
        assert!(is_workbench_file_name("forge.json"));
        assert!(is_workbench_file_name("DATA.JSON"));
        assert!(is_workbench_file_name("view.html"));

        assert!(!is_workbench_file_name(".forge.json"));
        assert!(!is_workbench_file_name(".board.json"));
        assert!(!is_workbench_file_name("notes.json"));
        assert!(!is_workbench_file_name("README.md"));
        assert!(!is_workbench_file_name(""));
    }

    #[test]
    fn parses_renderer_kinds_and_rejects_unsafe_manifest_paths() {
        assert_eq!(
            ForgeRendererKind::parse("builtin:graph").unwrap(),
            ForgeRendererKind::Builtin("graph".into())
        );
        assert_eq!(
            ForgeRendererKind::parse("sandbox:html").unwrap(),
            ForgeRendererKind::SandboxHtml
        );
        assert_eq!(
            ForgeRendererKind::parse("plugin:wuxia-map/realm-tree").unwrap(),
            ForgeRendererKind::Plugin {
                plugin_id: "wuxia-map".into(),
                view_type: "realm-tree".into(),
            }
        );

        assert!(ForgeRendererKind::parse("builtin:../bad").is_err());
        assert!(ForgeRendererKind::parse("plugin:only-id").is_err());
        assert!(ForgeRendererKind::parse("unknown:foo").is_err());

        let valid = r#"{
            "schema": "zembla.forge/v1",
            "title": "物品流转",
            "renderer": "sandbox:html",
            "data_file": "data.json",
            "html_file": "view.html",
            "custom": 1
        }"#;
        let parsed = parse_forge_manifest(valid).unwrap();
        assert_eq!(parsed.title, "物品流转");
        assert_eq!(parsed.extra.get("custom"), Some(&json!(1)));

        let bad_schema = r#"{"schema":"other/v2","title":"A","renderer":"builtin:graph"}"#;
        assert!(parse_forge_manifest(bad_schema).is_err());

        let traversal = r#"{"schema":"zembla.forge/v1","title":"A","renderer":"sandbox:html","html_file":"../secret.html"}"#;
        assert!(parse_forge_manifest(traversal).is_err());
    }
}
