//! 全局 Agent 个性化档案（`user.md` 与各助手 `soul.md`）以及动态记忆模式（无 I/O）。

use crate::{Error, Result};
use serde::{Deserialize, Serialize};

/// 单份 Agent 个性化档案的最大字节数（32 KiB）。
pub const MAX_PROFILE_BYTES: usize = 32 * 1024;

const MEMORY_SECTION_HEADING: &str = "## 动态记忆";

/// Agent 动态记忆写入策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentMemoryMode {
    /// 消极：绝不主动记录，仅在作者明确要求时写入并经确认。
    #[default]
    Passive,
    /// 主动：发现值得跨作品长期保留的习惯时主动提议，写入前需确认。
    Proactive,
    /// 自由：完全由助手自动记录并直接写入，用户可随时查看与修改。
    Free,
}

/// 全局个性化档案目标（保存在应用配置目录 `agents/` 下）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentProfileTarget {
    User,
    Preference,
    Manuscript,
    Outline,
    Entry,
    Board,
    Guide,
}

impl AgentProfileTarget {
    pub const ALL: [Self; 7] = [
        Self::User,
        Self::Preference,
        Self::Manuscript,
        Self::Outline,
        Self::Entry,
        Self::Board,
        Self::Guide,
    ];

    /// 对应的磁盘文件名（位于应用配置目录 `agents/` 下）。
    pub const fn file_name(self) -> &'static str {
        match self {
            Self::User => "user.md",
            Self::Preference => "preference.md",
            Self::Manuscript => "manuscript.md",
            Self::Outline => "outline.md",
            Self::Entry => "entry.md",
            Self::Board => "board.md",
            Self::Guide => "guide.md",
        }
    }
}

/// 动态记忆更新方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryWriteOp {
    Append,
    Replace,
}

/// 六位助手的个性与记忆档案（`soul.md`）。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "snake_case")]
pub struct AgentSouls {
    pub preference: String,
    pub manuscript: String,
    pub outline: String,
    pub entry: String,
    pub board: String,
    pub guide: String,
}

impl AgentSouls {
    pub fn get(&self, target: AgentProfileTarget) -> &str {
        match target {
            AgentProfileTarget::User => "",
            AgentProfileTarget::Preference => &self.preference,
            AgentProfileTarget::Manuscript => &self.manuscript,
            AgentProfileTarget::Outline => &self.outline,
            AgentProfileTarget::Entry => &self.entry,
            AgentProfileTarget::Board => &self.board,
            AgentProfileTarget::Guide => &self.guide,
        }
    }

    pub fn set(&mut self, target: AgentProfileTarget, value: String) {
        match target {
            AgentProfileTarget::User => {}
            AgentProfileTarget::Preference => self.preference = value,
            AgentProfileTarget::Manuscript => self.manuscript = value,
            AgentProfileTarget::Outline => self.outline = value,
            AgentProfileTarget::Entry => self.entry = value,
            AgentProfileTarget::Board => self.board = value,
            AgentProfileTarget::Guide => self.guide = value,
        }
    }
}

/// 一次性读取/返回给前端的全局个性化配置包。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "snake_case")]
pub struct AgentProfilesBundle {
    pub memory_mode: AgentMemoryMode,
    pub user_profile: String,
    pub souls: AgentSouls,
}

/// 规范化个性化档案 Markdown（去 BOM、统一 LF、纯空白视为空、限制 32 KiB、非空保留末尾换行）。
pub fn normalize_profile_markdown(raw: &str) -> Result<String> {
    let cleaned = raw
        .strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let trimmed = cleaned.trim_end();
    if trimmed.trim().is_empty() {
        return Ok(String::new());
    }
    let normalized = format!("{trimmed}\n");
    if normalized.len() > MAX_PROFILE_BYTES {
        return Err(Error::Validate(format!(
            "个性化档案内容过长（最多 {} KB）",
            MAX_PROFILE_BYTES / 1024
        )));
    }
    Ok(normalized)
}

fn format_memory_bullet(content: &str) -> Result<String> {
    let normalized = normalize_profile_markdown(content)?;
    if normalized.is_empty() {
        return Err(Error::Validate("记忆内容不能为空".into()));
    }
    let trimmed = normalized.trim();
    if trimmed.starts_with("- ") || trimmed.starts_with("* ") || trimmed.starts_with('#') {
        return Ok(trimmed.to_owned());
    }
    let lines: Vec<&str> = trimmed.lines().collect();
    if lines.len() <= 1 {
        return Ok(format!("- {trimmed}"));
    }
    let mut formatted = Vec::with_capacity(lines.len());
    for (idx, line) in lines.iter().enumerate() {
        let piece = line.trim_end();
        if idx == 0 {
            formatted.push(format!("- {}", piece.trim_start()));
        } else if piece.is_empty() {
            formatted.push(String::new());
        } else {
            formatted.push(format!("  {piece}"));
        }
    }
    Ok(formatted.join("\n"))
}

/// 将 `append` 或 `replace` 操作应用到现有档案文本上。
pub fn apply_memory_operation(existing: &str, op: MemoryWriteOp, content: &str) -> Result<String> {
    match op {
        MemoryWriteOp::Replace => normalize_profile_markdown(content),
        MemoryWriteOp::Append => {
            let entry = format_memory_bullet(content)?;
            let base = normalize_profile_markdown(existing)?;
            if base.is_empty() {
                return normalize_profile_markdown(&format!("{MEMORY_SECTION_HEADING}\n\n{entry}"));
            }

            let lines: Vec<&str> = base.trim_end_matches('\n').split('\n').collect();
            if let Some(heading_idx) = lines
                .iter()
                .position(|line| line.trim() == MEMORY_SECTION_HEADING)
            {
                let next_section_idx = lines
                    .iter()
                    .enumerate()
                    .skip(heading_idx + 1)
                    .find(|(_, line)| line.starts_with("## "))
                    .map(|(idx, _)| idx);

                let insert_before = next_section_idx.unwrap_or(lines.len());
                let mut content_end = insert_before;
                while content_end > heading_idx + 1 && lines[content_end - 1].trim().is_empty() {
                    content_end -= 1;
                }

                let mut rebuilt: Vec<String> = Vec::with_capacity(lines.len() + 4);
                for line in &lines[..content_end] {
                    rebuilt.push((*line).to_owned());
                }
                if content_end == heading_idx + 1 {
                    rebuilt.push(String::new());
                }
                for entry_line in entry.lines() {
                    rebuilt.push(entry_line.to_owned());
                }
                if insert_before < lines.len() {
                    rebuilt.push(String::new());
                    for line in &lines[insert_before..] {
                        rebuilt.push((*line).to_owned());
                    }
                }
                return normalize_profile_markdown(&rebuilt.join("\n"));
            }

            let joined = format!("{}\n\n{MEMORY_SECTION_HEADING}\n\n{entry}", base.trim_end());
            normalize_profile_markdown(&joined)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_bom_crlf_whitespace_and_rejects_oversized_profiles() {
        assert_eq!(normalize_profile_markdown("   \r\n\t  ").unwrap(), "");
        assert_eq!(
            normalize_profile_markdown("\u{feff}# 偏好\r\n- 克制表达  \r\n\r\n").unwrap(),
            "# 偏好\n- 克制表达\n"
        );

        let oversized = "a".repeat(MAX_PROFILE_BYTES + 10);
        assert!(matches!(
            normalize_profile_markdown(&oversized),
            Err(Error::Validate(_))
        ));
    }

    #[test]
    fn appends_into_new_or_existing_dynamic_memory_section_and_supports_replace() {
        let from_empty =
            apply_memory_operation("", MemoryWriteOp::Append, "少用形容词堆砌").unwrap();
        assert_eq!(from_empty, "## 动态记忆\n\n- 少用形容词堆砌\n");

        let with_persona = "# 性格设定\n- 直接指出节奏拖沓处\n";
        let appended_section =
            apply_memory_operation(with_persona, MemoryWriteOp::Append, "偏好短句对白").unwrap();
        assert_eq!(
            appended_section,
            "# 性格设定\n- 直接指出节奏拖沓处\n\n## 动态记忆\n\n- 偏好短句对白\n"
        );

        let existing_between = "# 性格\n- 冷静\n\n## 动态记忆\n\n- 第一条\n\n## 其他约定\n- 保留\n";
        let inserted =
            apply_memory_operation(existing_between, MemoryWriteOp::Append, "- 第二条").unwrap();
        assert_eq!(
            inserted,
            "# 性格\n- 冷静\n\n## 动态记忆\n\n- 第一条\n- 第二条\n\n## 其他约定\n- 保留\n"
        );

        let replaced =
            apply_memory_operation(&inserted, MemoryWriteOp::Replace, "# 全新档案\n- 重整后\n")
                .unwrap();
        assert_eq!(replaced, "# 全新档案\n- 重整后\n");
    }
}
