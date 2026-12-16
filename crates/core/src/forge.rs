//! Forge 工作台视图规范（`zembla.forge/v1`）：渲染器解析、目录包校验与默认模板（无 I/O）。

use crate::{
    Error, Result,
    naming::{to_file_stem, validate_display_name},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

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

/// 创建工作台视图时可选的内置模板。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForgeTemplateKind {
    Graph,
    Timeline,
    Matrix,
    SandboxHtml,
}

/// 生成的模板文件集合（相对 `工作台/` 目录）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeTemplateOutput {
    pub is_bundle: bool,
    pub root_entry: String,
    pub files: Vec<(String, String)>,
}

/// 根据标题、模板类型与简介生成规范的 `zembla.forge/v1` 初始文件。
pub fn build_template_files(
    title: &str,
    template: ForgeTemplateKind,
    description: &str,
) -> Result<ForgeTemplateOutput> {
    let clean_title = title.trim();
    validate_display_name(clean_title)?;
    let stem = to_file_stem(clean_title);
    let desc = description.trim();

    match template {
        ForgeTemplateKind::Graph => {
            let file_name = format!("{stem}.forge.json");
            let desc_text = if desc.is_empty() {
                "记录人物关系、势力层级或关键物品的流转去向。"
            } else {
                desc
            };
            let manifest = json!({
                "schema": FORGE_SCHEMA_V1,
                "title": clean_title,
                "renderer": "builtin:graph",
                "description": desc_text,
                "data": {
                    "nodes": [
                        { "id": "n1", "label": "核心角色或物体", "group": "主线", "note": "点击可跳转关联设定或文稿" },
                        { "id": "n2", "label": "关联人物或地点", "group": "关系网", "note": "可由 Atlas 根据正文随时补充" }
                    ],
                    "edges": [
                        { "from": "n1", "to": "n2", "label": "关联 / 持有" }
                    ]
                }
            });
            let pretty = serialize_pretty(&manifest)?;
            Ok(ForgeTemplateOutput {
                is_bundle: false,
                root_entry: file_name.clone(),
                files: vec![(file_name, pretty)],
            })
        }
        ForgeTemplateKind::Timeline => {
            let file_name = format!("{stem}.forge.json");
            let desc_text = if desc.is_empty() {
                "按时间或泳道梳理伏笔埋设、事件因果与推进节奏。"
            } else {
                desc
            };
            let manifest = json!({
                "schema": FORGE_SCHEMA_V1,
                "title": clean_title,
                "renderer": "builtin:timeline",
                "description": desc_text,
                "data": {
                    "lanes": ["主线", "伏笔线"],
                    "events": [
                        { "id": "e1", "time": "第 1 章 · 开篇", "lane": "主线", "title": "起风的傍晚", "detail": "埋下关键线索", "tags": ["开篇"] },
                        { "id": "e2", "time": "第 3 章 · 转折", "lane": "伏笔线", "title": "旧物重现", "detail": "前文细节在此呼应", "tags": ["伏笔"] }
                    ]
                }
            });
            let pretty = serialize_pretty(&manifest)?;
            Ok(ForgeTemplateOutput {
                is_bundle: false,
                root_entry: file_name.clone(),
                files: vec![(file_name, pretty)],
            })
        }
        ForgeTemplateKind::Matrix => {
            let file_name = format!("{stem}.forge.json");
            let desc_text = if desc.is_empty() {
                "用交叉表格追踪角色状态、细节复用或场次出场情况。"
            } else {
                desc
            };
            let manifest = json!({
                "schema": FORGE_SCHEMA_V1,
                "title": clean_title,
                "renderer": "builtin:matrix",
                "description": desc_text,
                "data": {
                    "columns": ["第 1 章", "第 2 章", "第 3 章"],
                    "rows": [
                        {
                            "id": "r1",
                            "label": "关键线索 / 角色",
                            "cells": { "第 1 章": "初次出现", "第 2 章": "暂未提及", "第 3 章": "再次呼应" }
                        }
                    ]
                }
            });
            let pretty = serialize_pretty(&manifest)?;
            Ok(ForgeTemplateOutput {
                is_bundle: false,
                root_entry: file_name.clone(),
                files: vec![(file_name, pretty)],
            })
        }
        ForgeTemplateKind::SandboxHtml => {
            let dir_name = stem;
            let desc_text = if desc.is_empty() {
                "数据与界面分离的自定义 HTML 沙箱视图，可由 Atlas 自由扩展结构与交互。"
            } else {
                desc
            };
            let manifest = json!({
                "schema": FORGE_SCHEMA_V1,
                "title": clean_title,
                "renderer": "sandbox:html",
                "description": desc_text,
                "data_file": "data.json",
                "html_file": "view.html"
            });
            let data = json!({
                "summary": desc_text,
                "items": [
                    { "id": "item-1", "title": "示例条目 A", "tag": "第一幕", "note": "在 view.html 中可按题材自由绘制图形、卡片或地图" },
                    { "id": "item-2", "title": "示例条目 B", "tag": "伏笔", "note": "点击右上角按钮可让 Atlas 依据正文/设定继续扩充本图" }
                ]
            });
            let html = default_sandbox_view_html(clean_title);
            Ok(ForgeTemplateOutput {
                is_bundle: true,
                root_entry: dir_name.clone(),
                files: vec![
                    (
                        format!("{dir_name}/forge.json"),
                        serialize_pretty(&manifest)?,
                    ),
                    (format!("{dir_name}/data.json"), serialize_pretty(&data)?),
                    (format!("{dir_name}/view.html"), html),
                ],
            })
        }
    }
}

fn serialize_pretty(value: &Value) -> Result<String> {
    let mut out = serde_json::to_string_pretty(value)
        .map_err(|err| Error::Validate(format!("生成工作台 JSON 失败：{err}")))?;
    out.push('\n');
    Ok(out)
}

fn escape_html_text(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn default_sandbox_view_html(title: &str) -> String {
    let safe_title = escape_html_text(title);
    format!(
        r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    :root {{
      color-scheme: light dark;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      padding: 20px;
      font-family: var(--zembla-font-sans, system-ui, -apple-system, sans-serif);
      background: var(--zembla-bg, #faf6f0);
      color: var(--zembla-ink, #2b2118);
      line-height: 1.6;
    }}
    header {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 14px;
      margin-bottom: 16px;
      border-bottom: 1px solid var(--zembla-line, #e4d8ca);
    }}
    h1 {{
      margin: 0;
      font-size: 18px;
      font-weight: 600;
    }}
    .summary {{
      margin: 4px 0 0;
      font-size: 12.5px;
      color: var(--zembla-ink-soft, #6f5d4f);
    }}
    .actions {{ display: flex; gap: 8px; flex-wrap: wrap; }}
    button {{
      cursor: pointer;
      border-radius: 6px;
      border: 1px solid var(--zembla-line, #e4d8ca);
      background: var(--zembla-panel, #f4ede3);
      color: var(--zembla-ink, #2b2118);
      padding: 6px 12px;
      font-size: 12px;
    }}
    button.primary {{
      background: var(--zembla-accent, #b5542e);
      border-color: var(--zembla-accent, #b5542e);
      color: #fff;
    }}
    .grid {{
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 12px;
    }}
    .card {{
      border: 1px solid var(--zembla-line, #e4d8ca);
      background: var(--zembla-panel, #f4ede3);
      border-radius: 8px;
      padding: 12px 14px;
    }}
    .tag {{
      display: inline-block;
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--zembla-bg, #faf6f0);
      color: var(--zembla-accent, #b5542e);
      margin-bottom: 6px;
    }}
    .card h2 {{ margin: 0 0 6px; font-size: 14px; }}
    .card p {{ margin: 0; font-size: 12.5px; color: var(--zembla-ink-soft, #6f5d4f); }}
    .card-foot {{
      margin-top: 10px;
      display: flex;
      gap: 8px;
    }}
  </style>
</head>
<body>
  <header>
    <div>
      <h1 id="view-title">{safe_title}</h1>
      <p id="view-summary" class="summary"></p>
    </div>
    <div class="actions">
      <button type="button" id="btn-add">+ 添加示例条目</button>
      <button type="button" class="primary" id="btn-atlas">请 Atlas 定制此视图</button>
    </div>
  </header>
  <main id="items-grid" class="grid"></main>

  <script>
    (function () {{
      let currentData = {{ items: [] }};

      function render(data) {{
        currentData = data && typeof data === "object" ? data : {{ items: [] }};
        const summaryEl = document.getElementById("view-summary");
        if (summaryEl) summaryEl.textContent = currentData.summary || "";
        const grid = document.getElementById("items-grid");
        if (!grid) return;
        grid.innerHTML = "";
        const items = Array.isArray(currentData.items) ? currentData.items : [];
        items.forEach(function (item) {{
          const card = document.createElement("article");
          card.className = "card";
          if (item.tag) {{
            const tag = document.createElement("span");
            tag.className = "tag";
            tag.textContent = String(item.tag);
            card.appendChild(tag);
          }}
          const title = document.createElement("h2");
          title.textContent = item.title ? String(item.title) : "未命名条目";
          card.appendChild(title);
          if (item.note) {{
            const note = document.createElement("p");
            note.textContent = String(item.note);
            card.appendChild(note);
          }}
          if (item.ref) {{
            const foot = document.createElement("div");
            foot.className = "card-foot";
            const jump = document.createElement("button");
            jump.type = "button";
            jump.textContent = "打开关联文稿";
            jump.addEventListener("click", function () {{
              window.ZemblaForge.navigate(String(item.ref));
            }});
            foot.appendChild(jump);
            card.appendChild(foot);
          }}
          grid.appendChild(card);
        }});
      }}

      document.getElementById("btn-add").addEventListener("click", function () {{
        const items = Array.isArray(currentData.items) ? currentData.items.slice() : [];
        items.push({{
          id: "item-" + (items.length + 1),
          title: "新增节点 " + (items.length + 1),
          tag: "手记",
          note: "通过 ZemblaForge.proposeDataUpdate 提交到 data.json"
        }});
        const next = Object.assign({{}}, currentData, {{ items: items }});
        window.ZemblaForge.proposeDataUpdate(next, "在沙箱视图中新增 1 条示例条目");
      }});

      document.getElementById("btn-atlas").addEventListener("click", function () {{
        window.ZemblaForge.askAtlas(
          "请帮我定制「{safe_title}」工作台视图：阅读当前作品的相关正文与设定，更新 data.json 的结构化数据，并优化 view.html 的视觉布局与交互（保持使用 --zembla-* 主题变量）。"
        );
      }});

      window.ZemblaForge.onInit(function (payload) {{
        if (payload && payload.title) {{
          const el = document.getElementById("view-title");
          if (el) el.textContent = payload.title;
        }}
        render(payload ? payload.data : {{}});
      }});
      window.ZemblaForge.onData(render);
    }})();
  </script>
</body>
</html>
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn builds_single_file_and_sandbox_bundle_templates() {
        let graph = build_template_files("宗门关系", ForgeTemplateKind::Graph, "").unwrap();
        assert!(!graph.is_bundle);
        assert_eq!(graph.files.len(), 1);
        assert_eq!(graph.files[0].0, "宗门关系.forge.json");
        let parsed_graph = parse_forge_manifest(&graph.files[0].1).unwrap();
        assert_eq!(parsed_graph.renderer, "builtin:graph");
        assert!(parsed_graph.data.is_some());

        let sandbox = build_template_files(
            "关键物品流转",
            ForgeTemplateKind::SandboxHtml,
            "日常道具去向",
        )
        .unwrap();
        assert!(sandbox.is_bundle);
        assert_eq!(sandbox.files.len(), 3);
        assert_eq!(sandbox.files[0].0, "关键物品流转/forge.json");
        assert_eq!(sandbox.files[1].0, "关键物品流转/data.json");
        assert_eq!(sandbox.files[2].0, "关键物品流转/view.html");
        let parsed_sandbox = parse_forge_manifest(&sandbox.files[0].1).unwrap();
        assert_eq!(parsed_sandbox.renderer, "sandbox:html");
        assert!(sandbox.files[2].1.contains("ZemblaForge"));
    }
}
