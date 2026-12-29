//! 旧版数据（固定助手、区域、档案、Skill、Papyrus）向新 Harness 迁移的纯逻辑规划与分类器。
//!
//! 严格对齐 `docs/redesign/architecture-review.md` §11 与 `docs/redesign/development-plan.md` 阶段 3：
//! - 绝不改写任何用户 Markdown 文件；
//! - 绝不把旧区域重新当作新身份，只映射为资源边界或默认岗位模板；
//! - 保留历史署名，混合内容不靠猜测拆分给多个人，而是显式送入迁移待审区（`MigrationReviewItem`）；
//! - 旧 Skill 保留来源、版本、启停与路径边界，不自动扩大可见范围或把旧总纲塞进所有助手公共上下文。

use crate::{
    agent_profile::{AgentProfileTarget, AgentProfilesBundle},
    harness::context::SkillTriggerMode,
    skill::SkillTrigger,
};
use serde::{Deserialize, Serialize};

/// 旧固定助手档案拆分后的结构化结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedLegacyProfile {
    pub legacy_area: String,
    pub suggested_display_name: String,
    /// 作者手写的人格正文（不含 `## 动态记忆` 区块）。
    pub persona_body: String,
    /// 从 `## 动态记忆` 中抽出的待审条目（默认进候选/待审区，绝不自动当成跨书事实）。
    pub dynamic_memory_bullets: Vec<String>,
    /// 若档案包含疑似剧情专名或混合内容，标明需要作者人工确认。
    pub needs_manual_review: bool,
}

/// 迁移待审区条目（归属不明的内容绝不乱猜自动提升）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MigrationReviewItem {
    pub item_id: String,
    pub source: String,
    pub proposed_target: String,
    pub raw_excerpt: String,
    pub reason: String,
}

/// 旧区域向新岗位模板/资源边界的映射项（旧区域仅作资源边界，绝不再当身份）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LegacyAreaRoleMapping {
    pub legacy_area: String,
    pub role_name: String,
    pub is_editor_in_chief: bool,
    pub allowed_prefixes: Vec<String>,
}

/// 拆分 `## 动态记忆` 区块与作者原写人格正文（保留原始语义，不改写源文件）。
pub fn split_legacy_profile_markdown(raw: &str) -> (String, Vec<String>) {
    let cleaned = raw
        .strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut persona_lines = Vec::new();
    let mut memory_bullets = Vec::new();
    let mut in_memory = false;

    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed == "## 动态记忆" {
            in_memory = true;
            continue;
        }
        if in_memory && trimmed.starts_with("## ") {
            in_memory = false;
        }
        if in_memory {
            let bullet = trimmed
                .strip_prefix("- ")
                .or_else(|| trimmed.strip_prefix("* "))
                .unwrap_or(trimmed)
                .trim();
            if !bullet.is_empty() {
                memory_bullets.push(bullet.to_owned());
            }
        } else {
            persona_lines.push(line);
        }
    }

    let persona = persona_lines.join("\n").trim().to_owned();
    (persona, memory_bullets)
}

/// 将旧固定区域名称映射到默认岗位名称与资源边界（只读模板，不再作为身份）。
pub fn default_legacy_area_mappings() -> Vec<LegacyAreaRoleMapping> {
    vec![
        LegacyAreaRoleMapping {
            legacy_area: "preference".into(),
            role_name: "主编".into(),
            is_editor_in_chief: true,
            allowed_prefixes: vec![],
        },
        LegacyAreaRoleMapping {
            legacy_area: "manuscript".into(),
            role_name: "主笔".into(),
            is_editor_in_chief: false,
            allowed_prefixes: vec!["正文".into()],
        },
        LegacyAreaRoleMapping {
            legacy_area: "outline".into(),
            role_name: "架构师".into(),
            is_editor_in_chief: false,
            allowed_prefixes: vec!["大纲".into()],
        },
        LegacyAreaRoleMapping {
            legacy_area: "entry".into(),
            role_name: "设定与资料专员".into(),
            is_editor_in_chief: false,
            allowed_prefixes: vec!["设定".into(), "资料".into()],
        },
        LegacyAreaRoleMapping {
            legacy_area: "board".into(),
            role_name: "工作台创造助手".into(),
            is_editor_in_chief: false,
            allowed_prefixes: vec!["工作台".into()],
        },
        LegacyAreaRoleMapping {
            legacy_area: "guide".into(),
            role_name: "写作指南顾问".into(),
            is_editor_in_chief: false,
            allowed_prefixes: vec!["指南".into()],
        },
    ]
}

fn default_legacy_display_name(target: AgentProfileTarget) -> &'static str {
    match target {
        AgentProfileTarget::User => "作者",
        AgentProfileTarget::Preference => "Folio（迁移自原总控）",
        AgentProfileTarget::Manuscript => "After（迁移自原正文助手）",
        AgentProfileTarget::Outline => "Vague（迁移自原大纲助手）",
        AgentProfileTarget::Entry => "Before（迁移自原设定助手）",
        AgentProfileTarget::Board => "Forge（迁移自原工作台助手）",
        AgentProfileTarget::Guide => "Guide（迁移自原指南助手）",
    }
}

fn area_key_for_target(target: AgentProfileTarget) -> &'static str {
    match target {
        AgentProfileTarget::User => "user",
        AgentProfileTarget::Preference => "preference",
        AgentProfileTarget::Manuscript => "manuscript",
        AgentProfileTarget::Outline => "outline",
        AgentProfileTarget::Entry => "entry",
        AgentProfileTarget::Board => "board",
        AgentProfileTarget::Guide => "guide",
    }
}

/// 分类旧版 `AgentProfilesBundle`：区分作者档案、独立助手人格与迁移待审条目。
pub fn classify_legacy_profiles(
    bundle: &AgentProfilesBundle,
) -> (Vec<ParsedLegacyProfile>, Vec<MigrationReviewItem>) {
    let mut parsed_profiles = Vec::new();
    let mut review_items = Vec::new();

    if !bundle.user_profile.trim().is_empty() {
        let (body, bullets) = split_legacy_profile_markdown(&bundle.user_profile);
        if !body.is_empty() {
            review_items.push(MigrationReviewItem {
                item_id: "review:user_profile:body".into(),
                source: "agents/user.md".into(),
                proposed_target: "author_memory_candidate".into(),
                raw_excerpt: body,
                reason: "原 user.md 正文可能混有跨书偏好与单书要求，请确认后采纳。".into(),
            });
        }
        for (idx, b) in bullets.into_iter().enumerate() {
            review_items.push(MigrationReviewItem {
                item_id: format!("review:user_profile:bullet:{idx}"),
                source: "agents/user.md##动态记忆".into(),
                proposed_target: "author_memory_candidate".into(),
                raw_excerpt: b,
                reason: "原动态记忆进入待审候选，不自动升级为跨书长期约束。".into(),
            });
        }
    }

    for target in [
        AgentProfileTarget::Preference,
        AgentProfileTarget::Manuscript,
        AgentProfileTarget::Outline,
        AgentProfileTarget::Entry,
        AgentProfileTarget::Board,
        AgentProfileTarget::Guide,
    ] {
        let raw = bundle.souls.get(target);
        if raw.trim().is_empty() {
            continue;
        }
        let area = area_key_for_target(target);
        let (persona_body, bullets) = split_legacy_profile_markdown(raw);
        let needs_manual_review = !bullets.is_empty();
        for (idx, b) in bullets.iter().enumerate() {
            review_items.push(MigrationReviewItem {
                item_id: format!("review:soul:{area}:bullet:{idx}"),
                source: format!("agents/{area}.md##动态记忆"),
                proposed_target: format!("assistant_memory_candidate:{area}"),
                raw_excerpt: b.clone(),
                reason: "旧动态记忆可能夹杂单书剧情事实，保留在待审区由作者确认归属。".into(),
            });
        }
        parsed_profiles.push(ParsedLegacyProfile {
            legacy_area: area.into(),
            suggested_display_name: default_legacy_display_name(target).into(),
            persona_body,
            dynamic_memory_bullets: bullets,
            needs_manual_review,
        });
    }

    (parsed_profiles, review_items)
}

/// 将旧 Skill 触发模式映射到新 `SkillTriggerMode`（显式区分旧“手动可发现”与新“仅手动”）。
pub fn map_legacy_skill_trigger(trigger: SkillTrigger) -> SkillTriggerMode {
    match trigger {
        SkillTrigger::Always => SkillTriggerMode::Always,
        SkillTrigger::Manual => SkillTriggerMode::OnDemand,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_profile::{AgentMemoryMode, AgentSouls};

    #[test]
    fn separates_author_persona_from_dynamic_memory_into_review_queue() {
        let bundle = AgentProfilesBundle {
            memory_mode: AgentMemoryMode::Proactive,
            user_profile: "偏好克制叙事。\n\n## 动态记忆\n- 避免解释性套语\n".into(),
            souls: AgentSouls {
                manuscript:
                    "# 执笔风格\n注重感官细节。\n\n## 动态记忆\n- 《夏日末班车》里凛喜欢蓝信封\n"
                        .into(),
                ..AgentSouls::default()
            },
        };

        let (profiles, review) = classify_legacy_profiles(&bundle);
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].legacy_area, "manuscript");
        assert_eq!(profiles[0].persona_body, "# 执笔风格\n注重感官细节。");
        assert_eq!(profiles[0].dynamic_memory_bullets.len(), 1);
        assert!(profiles[0].needs_manual_review);

        // user.md 正文 + user.md 动态记忆 + manuscript 动态记忆 全部显式进入迁移待审区
        assert_eq!(review.len(), 3);
        assert!(
            review
                .iter()
                .any(|r| r.raw_excerpt.contains("夏日末班车") && r.source.contains("manuscript"))
        );
    }

    #[test]
    fn maps_legacy_skill_triggers_without_losing_discoverability() {
        assert_eq!(
            map_legacy_skill_trigger(SkillTrigger::Always),
            SkillTriggerMode::Always
        );
        assert_eq!(
            map_legacy_skill_trigger(SkillTrigger::Manual),
            SkillTriggerMode::OnDemand
        );
    }
}
