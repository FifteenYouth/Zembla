//! 作品内文件与大纲节点操作（T2.4 / T2.5）：新建、改名、删除（移入回收站）、排序重编号与链接级联更新。
//!
//! 所有多步变更经由 [`crate::op_log`] 执行，保证任一步失败或中途崩溃时
//! 磁盘与数据库保持一致；改名或移动触发的链接改写会先对受影响文件建快照再原子写入。

use crate::{
    Error, Result,
    db::WorkDb,
    index::{
        IndexedFile, LinkMatchKind, LinkTargetEntry, LinkTargetIndex, Resolution,
        list_active_files, record_snapshot, scan_work,
    },
    op_log::{OpKind, OpPlan, PlannedStep, execute_op, execute_op_with_hook, push_rename_steps},
    work_fs::WorkRoot,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use zembla_core::{
    links::{apply_rewrites, format_wikilink, parse as parse_links},
    naming::{
        comparison_key, numbered_stem, parse_numbered_stem, should_warn_path_length, to_file_stem,
        validate_display_name,
    },
    outline::{TocChildInput, parse_outline, regenerate_toc},
    path::WorkPath,
    tree::{
        FrontmatterSummary, compare_node_stems, extract_frontmatter_summary, split_stem_number,
    },
    work::{FileKind, LevelDef, Manifest, classify_file},
};

/// 指向被改名/删除节点的受影响链接文件摘要。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AffectedLinkFile {
    pub path: String,
    pub match_count: usize,
}

/// 改名或删除操作前的影响预览。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImpactPreview {
    pub affected_links: Vec<AffectedLinkFile>,
    pub delete_targets: Vec<String>,
}

/// 新建或改名操作结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MutationOutcome {
    pub target_path: WorkPath,
    pub path_length_warning: bool,
}

/// 插入层级迁移计划中的单个章节移动明细。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MovedChapterPlan {
    pub chapter_title: String,
    pub source_outline_path: String,
    pub target_outline_path: String,
    pub source_manuscript_path: Option<String>,
    pub target_manuscript_path: Option<String>,
}

/// 插入层级迁移计划中的单个卷迁移计划。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InsertLevelStepPlan {
    pub volume_name: String,
    pub volume_outline_path: String,
    pub default_container_name: String,
    pub default_container_outline_dir: String,
    pub chapters: Vec<MovedChapterPlan>,
}

/// 插入全书层级前的影响预览。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InsertLevelPreview {
    pub before_levels: Vec<LevelDef>,
    pub after_levels: Vec<LevelDef>,
    pub affected_volumes: Vec<String>,
    pub moved_chapters_count: usize,
    pub plans: Vec<InsertLevelStepPlan>,
    pub warnings: Vec<String>,
}

/// 删除层级迁移中提升至父卷的章节计划。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromotedChapterPlan {
    pub chapter_title: String,
    pub source_outline_path: String,
    pub target_outline_path: String,
    pub source_manuscript_path: Option<String>,
    pub target_manuscript_path: Option<String>,
}

/// 删除层级中被移除容器的大纲内容保留记录。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreservedOutlineInfo {
    pub container_name: String,
    pub outline_path: String,
    pub destination_archive_path: String,
    pub summary_snippet: String,
}

/// 删除全书层级计划中的卷迁移项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoveLevelStepPlan {
    pub volume_name: String,
    pub removed_containers: Vec<String>,
    pub chapters: Vec<PromotedChapterPlan>,
}

/// 删除全书层级前的影响预览。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemoveLevelPreview {
    pub before_levels: Vec<LevelDef>,
    pub after_levels: Vec<LevelDef>,
    pub removed_level: LevelDef,
    pub affected_containers: Vec<String>,
    pub promoted_chapters_count: usize,
    pub plans: Vec<RemoveLevelStepPlan>,
    pub preserved_outlines: Vec<PreservedOutlineInfo>,
    pub conflicts: Vec<String>,
}

/// 新建节点或资源文件。
pub fn create_node(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    parent_path: Option<&WorkPath>,
    group: &str,
    display_name: &str,
) -> Result<MutationOutcome> {
    validate_display_name(display_name)?;
    let trimmed_name = display_name.trim();

    if group == "outline" || group == "manuscript" {
        return create_outline_node(work_root, db, manifest, parent_path, trimmed_name);
    }
    create_resource_node(work_root, db, manifest, parent_path, group, trimmed_name)
}

fn create_outline_node(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    parent_path: Option<&WorkPath>,
    display_name: &str,
) -> Result<MutationOutcome> {
    let parent_rel = resolve_outline_parent_rel(manifest, parent_path)?;
    let depth = if parent_rel.is_empty() {
        0usize
    } else {
        parent_rel.split('/').count()
    };
    if manifest.levels.is_empty() {
        return Err(Error::InvalidPath(
            "当前作品尚未配置层级规则，请先在 Preference 面板中设置全书层级后再创建结构节点。"
                .into(),
        ));
    }
    if depth >= manifest.levels.len() {
        return Err(Error::InvalidPath(
            "当前已经是叶子章节层级，不能继续新建子节点。".into(),
        ));
    }
    let is_leaf = depth + 1 == manifest.levels.len();
    let active_files = list_active_files(db)?;
    let siblings = collect_outline_siblings(manifest, &active_files, &parent_rel);

    let target_key = comparison_key(display_name);
    for sib in &siblings {
        let sib_title = resolve_sibling_display_title(work_root, sib);
        if comparison_key(&sib.display_name) == target_key
            || comparison_key(&sib_title) == target_key
        {
            return Err(Error::AlreadyExists);
        }
    }

    let next_count = siblings.len() + 1;
    let max_num = siblings.iter().filter_map(|s| s.number).max().unwrap_or(0);
    let next_num = max_num
        .checked_add(1)
        .ok_or_else(|| Error::InvalidPath("同级节点编号已达上限。".into()))?;
    let required_width = number_width_for_count(next_count.max(usize::from(next_num)));

    let mut steps = Vec::new();

    // 若新增后编号位数扩展（如超过 99），先把已有兄弟节点同步扩位。
    for sib in &siblings {
        if let Some(num) = sib.number {
            let old_prefix_len = sib
                .raw_stem
                .split_once('-')
                .map_or(0, |(digits, _)| digits.len());
            if old_prefix_len < required_width {
                let expanded = numbered_stem(num, required_width, &sib.display_name)?;
                if expanded != sib.raw_stem {
                    push_sibling_rename_steps(&mut steps, manifest, &parent_rel, sib, &expanded)?;
                }
            }
        }
    }

    let new_stem = numbered_stem(next_num, required_width, display_name)?;
    let outline_rel = join_rel(&parent_rel, &new_stem);
    let sanitized_differs = to_file_stem(display_name) != display_name;

    let created_path = if is_leaf {
        let leaf_path = WorkPath::new(format!("{}/{}.md", manifest.groups.outline, outline_rel))?;
        let content = build_initial_outline_md(display_name, sanitized_differs, false);
        steps.push(PlannedStep::CreateFile {
            path: leaf_path.clone(),
            bytes: content.into_bytes(),
        });
        leaf_path
    } else {
        let outline_dir = WorkPath::new(format!("{}/{}", manifest.groups.outline, outline_rel))?;
        let outline_index = WorkPath::new(format!(
            "{}/{}/_大纲.md",
            manifest.groups.outline, outline_rel
        ))?;
        steps.push(PlannedStep::CreateDir { path: outline_dir });
        let content = build_initial_outline_md(display_name, sanitized_differs, true);
        steps.push(PlannedStep::CreateFile {
            path: outline_index.clone(),
            bytes: content.into_bytes(),
        });

        // 同步创建正文侧对应文件夹（如果父级正文目录尚不存在则逐级补齐）。
        let ms_dir_str = format!("{}/{}", manifest.groups.manuscript, outline_rel);
        queue_missing_dirs(&mut steps, work_root, &ms_dir_str)?;
        outline_index
    };

    let parent_index_path = if parent_rel.is_empty() {
        WorkPath::new(format!("{}/_大纲.md", manifest.groups.outline))?
    } else {
        WorkPath::new(format!("{}/{parent_rel}/_大纲.md", manifest.groups.outline))?
    };
    let mut new_titles: Vec<String> = siblings
        .iter()
        .map(|s| resolve_sibling_display_title(work_root, s))
        .collect();
    new_titles.push(display_name.to_owned());
    queue_parent_toc_update(&mut steps, work_root, &parent_index_path, &new_titles, None)?;

    execute_op(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Create,
            detail: Some(format!("新建节点：{display_name}")),
            steps,
        },
    )?;
    scan_work(work_root, db, manifest)?;

    let abs_path = work_root.path().join(created_path.to_relative_path_buf());
    let path_length_warning = should_warn_path_length(&abs_path.to_string_lossy());
    Ok(MutationOutcome {
        target_path: created_path,
        path_length_warning,
    })
}

fn create_resource_node(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    parent_path: Option<&WorkPath>,
    group: &str,
    display_name: &str,
) -> Result<MutationOutcome> {
    let stem = to_file_stem(display_name);
    let sanitized_differs = stem != display_name;

    let mut steps = Vec::new();
    let created_path = match group {
        "guides" => {
            let dir_path = WorkPath::new(format!("{}/{stem}", manifest.groups.guides))?;
            if work_root.exists_exact_case(&dir_path)? {
                return Err(Error::AlreadyExists);
            }
            queue_missing_dirs(&mut steps, work_root, dir_path.as_str())?;
            let skill_path = WorkPath::new(format!("{}/{stem}/SKILL.md", manifest.groups.guides))?;
            let body =
                format!("---\nname: {display_name}\ndescription: \n---\n\n# {display_name}\n");
            steps.push(PlannedStep::CreateFile {
                path: skill_path.clone(),
                bytes: body.into_bytes(),
            });
            skill_path
        }
        "workbench" => {
            let base_dir = match parent_path {
                Some(p) => p.as_str().to_owned(),
                None => manifest.groups.workbench.clone(),
            };
            queue_missing_dirs(&mut steps, work_root, &base_dir)?;
            let board_path = WorkPath::new(format!("{base_dir}/{stem}.board.json"))?;
            if work_root.exists_exact_case(&board_path)? {
                return Err(Error::AlreadyExists);
            }
            steps.push(PlannedStep::CreateFile {
                path: board_path.clone(),
                bytes: b"{\n  \"nodes\": [],\n  \"edges\": []\n}\n".to_vec(),
            });
            board_path
        }
        _ => {
            let base_dir = match parent_path {
                Some(p) => p.as_str().to_owned(),
                None => match group {
                    "entries" => manifest.groups.entries.clone(),
                    "materials" => manifest.groups.materials.clone(),
                    _ => return Err(Error::InvalidPath("不支持的新建分组。".into())),
                },
            };
            queue_missing_dirs(&mut steps, work_root, &base_dir)?;
            let file_path = WorkPath::new(format!("{base_dir}/{stem}.md"))?;
            if work_root.exists_exact_case(&file_path)? {
                return Err(Error::AlreadyExists);
            }
            let body = if sanitized_differs {
                let escaped = escape_yaml_quoted(display_name);
                format!("---\ntitle: \"{escaped}\"\n---\n\n# {display_name}\n")
            } else {
                format!("# {display_name}\n")
            };
            steps.push(PlannedStep::CreateFile {
                path: file_path.clone(),
                bytes: body.into_bytes(),
            });
            file_path
        }
    };

    execute_op(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Create,
            detail: Some(format!("新建文件：{display_name}")),
            steps,
        },
    )?;
    scan_work(work_root, db, manifest)?;

    let abs_path = work_root.path().join(created_path.to_relative_path_buf());
    let path_length_warning = should_warn_path_length(&abs_path.to_string_lossy());
    Ok(MutationOutcome {
        target_path: created_path,
        path_length_warning,
    })
}

/// 预览改名或删除将影响到的链接文件与目标文件清单。
pub fn preview_impact(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    target_path: &WorkPath,
) -> Result<ImpactPreview> {
    let active_files = list_active_files(db)?;
    let delete_targets = collect_delete_file_paths(manifest, &active_files, target_path);
    let affected_links = find_affected_link_files(work_root, &active_files, manifest, target_path);
    Ok(ImpactPreview {
        affected_links,
        delete_targets: delete_targets
            .into_iter()
            .map(|p| p.as_str().to_owned())
            .collect(),
    })
}

/// 改名节点或资源文件；大纲与正文同步改名，只改大小写自动两步走。
pub fn rename_node(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    target_path: &WorkPath,
    new_display_name: &str,
) -> Result<MutationOutcome> {
    rename_node_with_hook(
        work_root,
        db,
        manifest,
        target_path,
        new_display_name,
        |_| {},
    )
}

#[doc(hidden)]
pub fn rename_node_with_hook<F>(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    target_path: &WorkPath,
    new_display_name: &str,
    after_step: F,
) -> Result<MutationOutcome>
where
    F: FnMut(usize),
{
    validate_display_name(new_display_name)?;
    let trimmed_name = new_display_name.trim();
    let active_files = list_active_files(db)?;

    if let Some((parent_rel, old_stem, is_dir)) =
        parse_outline_or_manuscript_target(manifest, target_path)
    {
        if old_stem.is_empty() {
            return Err(Error::InvalidPath("全书根大纲不能改名。".into()));
        }
        let siblings = collect_outline_siblings(manifest, &active_files, &parent_rel);
        let current_sib = siblings
            .iter()
            .find(|s| comparison_key(&s.raw_stem) == comparison_key(&old_stem))
            .ok_or_else(|| Error::InvalidPath("未找到要改名的节点。".into()))?;

        let old_title = resolve_sibling_display_title(work_root, current_sib);
        let new_stem = match parse_numbered_stem(&current_sib.raw_stem) {
            Some((num, _)) => {
                let width = current_sib
                    .raw_stem
                    .split_once('-')
                    .map_or(2, |(digits, _)| digits.len());
                numbered_stem(num, width, trimmed_name)?
            }
            None => to_file_stem(trimmed_name),
        };

        // 检查同级重名（排除自身，但允许仅改大小写）。
        let target_key = comparison_key(trimmed_name);
        for sib in &siblings {
            if comparison_key(&sib.raw_stem) == comparison_key(&current_sib.raw_stem) {
                continue;
            }
            let sib_title = resolve_sibling_display_title(work_root, sib);
            if comparison_key(&sib.display_name) == target_key
                || comparison_key(&sib_title) == target_key
            {
                return Err(Error::AlreadyExists);
            }
        }

        if new_stem == current_sib.raw_stem && old_title == trimmed_name {
            let abs_path = work_root.path().join(target_path.to_relative_path_buf());
            return Ok(MutationOutcome {
                target_path: target_path.clone(),
                path_length_warning: should_warn_path_length(&abs_path.to_string_lossy()),
            });
        }

        let mut steps = Vec::new();
        push_sibling_rename_steps(&mut steps, manifest, &parent_rel, current_sib, &new_stem)?;

        let new_rel = join_rel(&parent_rel, &new_stem);
        let new_target = if is_dir {
            WorkPath::new(format!("{}/{new_rel}/_大纲.md", manifest.groups.outline))?
        } else if current_sib.manuscript_path.is_some()
            && strip_group_prefix(target_path.as_str(), &manifest.groups.manuscript).is_some()
        {
            WorkPath::new(format!("{}/{new_rel}.md", manifest.groups.manuscript))?
        } else {
            WorkPath::new(format!("{}/{new_rel}.md", manifest.groups.outline))?
        };

        let parent_index_path = if parent_rel.is_empty() {
            WorkPath::new(format!("{}/_大纲.md", manifest.groups.outline))?
        } else {
            WorkPath::new(format!("{}/{parent_rel}/_大纲.md", manifest.groups.outline))?
        };
        let ordered_titles: Vec<String> = siblings
            .iter()
            .map(|s| {
                if comparison_key(&s.raw_stem) == comparison_key(&current_sib.raw_stem) {
                    trimmed_name.to_owned()
                } else {
                    resolve_sibling_display_title(work_root, s)
                }
            })
            .collect();
        queue_parent_toc_update(
            &mut steps,
            work_root,
            &parent_index_path,
            &ordered_titles,
            Some((trimmed_name, &old_title)),
        )?;

        let old_rel = join_rel(&parent_rel, &current_sib.raw_stem);
        let mut renamed_targets = collect_outline_renamed_targets(
            manifest,
            &active_files,
            &old_rel,
            &new_rel,
            is_dir,
            Some(trimmed_name),
        )?;
        queue_renamed_frontmatter_title_updates(
            &mut steps,
            work_root,
            &mut renamed_targets,
            trimmed_name,
        )?;
        append_link_rewrite_steps(
            &mut steps,
            work_root,
            db,
            manifest,
            &active_files,
            &renamed_targets,
        )?;

        execute_op_with_hook(
            work_root,
            db,
            OpPlan {
                kind: OpKind::Rename,
                detail: Some(format!("改名：{} -> {}", current_sib.raw_stem, new_stem)),
                steps,
            },
            after_step,
        )?;
        scan_work(work_root, db, manifest)?;

        let abs_path = work_root.path().join(new_target.to_relative_path_buf());
        return Ok(MutationOutcome {
            target_path: new_target,
            path_length_warning: should_warn_path_length(&abs_path.to_string_lossy()),
        });
    }

    // 指南 <指南名>/SKILL.md：重命名整个指南目录。
    if let Some(rel) = strip_group_prefix(target_path.as_str(), &manifest.groups.guides) {
        let segments: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
        if segments.len() == 2 && segments[1].eq_ignore_ascii_case("SKILL.md") {
            let new_stem = to_file_stem(trimmed_name);
            let old_dir = WorkPath::new(format!("{}/{}", manifest.groups.guides, segments[0]))?;
            let new_dir = WorkPath::new(format!("{}/{new_stem}", manifest.groups.guides))?;
            let mut steps = Vec::new();
            let old_prefix = format!("{}/{}/", manifest.groups.guides, segments[0]);
            let new_prefix = format!("{}/{new_stem}/", manifest.groups.guides);
            let mut renamed_targets = Vec::new();
            for file in &active_files {
                if let Some(rest) = strip_ci_prefix(file.path.as_str(), &old_prefix) {
                    let next_path = WorkPath::new(format!("{new_prefix}{rest}"))?;
                    let is_skill = rest.eq_ignore_ascii_case("SKILL.md");
                    renamed_targets.push(RenamedFileTarget {
                        file_id: file.id.clone(),
                        old_path: file.path.clone(),
                        new_path: next_path,
                        new_kind: file.kind,
                        title_override: if is_skill {
                            Some(trimmed_name.to_owned())
                        } else {
                            None
                        },
                    });
                }
            }
            push_rename_steps(&mut steps, old_dir, new_dir)?;
            if !renamed_targets.is_empty() {
                queue_renamed_frontmatter_title_updates(
                    &mut steps,
                    work_root,
                    &mut renamed_targets,
                    trimmed_name,
                )?;
                append_link_rewrite_steps(
                    &mut steps,
                    work_root,
                    db,
                    manifest,
                    &active_files,
                    &renamed_targets,
                )?;
            }
            execute_op_with_hook(
                work_root,
                db,
                OpPlan {
                    kind: OpKind::Rename,
                    detail: Some(format!("改名指南：{trimmed_name}")),
                    steps,
                },
                after_step,
            )?;
            scan_work(work_root, db, manifest)?;
            let new_target =
                WorkPath::new(format!("{}/{new_stem}/SKILL.md", manifest.groups.guides))?;
            let abs_path = work_root.path().join(new_target.to_relative_path_buf());
            return Ok(MutationOutcome {
                target_path: new_target,
                path_length_warning: should_warn_path_length(&abs_path.to_string_lossy()),
            });
        }
    }

    // 普通资源文件（设定、资料、工作台、其他）
    let (parent_str, file_name) = match target_path.as_str().rsplit_once('/') {
        Some((p, n)) => (Some(p), n),
        None => (None, target_path.as_str()),
    };
    let (raw_stem, ext) = if ends_with_ascii_ci(file_name, ".board.json") {
        (
            &file_name[..file_name.len() - ".board.json".len()],
            ".board.json",
        )
    } else if ends_with_ascii_ci(file_name, ".md") {
        (&file_name[..file_name.len() - 3], ".md")
    } else {
        (file_name, "")
    };

    let new_stem = match parse_numbered_stem(raw_stem) {
        Some((num, _)) => {
            let width = raw_stem.split_once('-').map_or(2, |(d, _)| d.len());
            numbered_stem(num, width, trimmed_name)?
        }
        None => to_file_stem(trimmed_name),
    };
    let new_target = match parent_str {
        Some(p) => WorkPath::new(format!("{p}/{new_stem}{ext}"))?,
        None => WorkPath::new(format!("{new_stem}{ext}"))?,
    };
    if new_target == *target_path {
        let abs_path = work_root.path().join(target_path.to_relative_path_buf());
        return Ok(MutationOutcome {
            target_path: target_path.clone(),
            path_length_warning: should_warn_path_length(&abs_path.to_string_lossy()),
        });
    }
    if comparison_key(new_target.as_str()) != comparison_key(target_path.as_str())
        && work_root.exists_exact_case(&new_target)?
    {
        return Err(Error::AlreadyExists);
    }

    let mut steps = Vec::new();
    push_rename_steps(&mut steps, target_path.clone(), new_target.clone())?;
    if let Some(target_file) = active_files
        .iter()
        .find(|f| comparison_key(f.path.as_str()) == comparison_key(target_path.as_str()))
    {
        let mut renamed_targets = vec![RenamedFileTarget {
            file_id: target_file.id.clone(),
            old_path: target_file.path.clone(),
            new_path: new_target.clone(),
            new_kind: classify_file(&new_target, &manifest.groups),
            title_override: Some(trimmed_name.to_owned()),
        }];
        queue_renamed_frontmatter_title_updates(
            &mut steps,
            work_root,
            &mut renamed_targets,
            trimmed_name,
        )?;
        append_link_rewrite_steps(
            &mut steps,
            work_root,
            db,
            manifest,
            &active_files,
            &renamed_targets,
        )?;
    }
    execute_op_with_hook(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Rename,
            detail: Some(format!("改名文件：{trimmed_name}")),
            steps,
        },
        after_step,
    )?;
    scan_work(work_root, db, manifest)?;

    let abs_path = work_root.path().join(new_target.to_relative_path_buf());
    Ok(MutationOutcome {
        target_path: new_target,
        path_length_warning: should_warn_path_length(&abs_path.to_string_lossy()),
    })
}

/// 删除节点或资源文件（连同大纲侧、正文侧与子项移入系统回收站，保留数据库软删除记录）。
pub fn delete_node(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    target_path: &WorkPath,
) -> Result<Vec<String>> {
    let active_files = list_active_files(db)?;
    let files_to_delete = collect_delete_file_paths(manifest, &active_files, target_path);
    if files_to_delete.is_empty() {
        return Err(Error::InvalidPath("未找到要删除的文件或节点。".into()));
    }

    let mut steps = Vec::new();
    let mut trashed = Vec::with_capacity(files_to_delete.len());
    for file_path in &files_to_delete {
        steps.push(PlannedStep::DeleteFile {
            path: file_path.clone(),
        });
        trashed.push(file_path.as_str().to_owned());
    }

    if let Some((parent_rel, old_stem, is_dir)) =
        parse_outline_or_manuscript_target(manifest, target_path)
    {
        if old_stem.is_empty() {
            return Err(Error::InvalidPath("全书根大纲不能删除。".into()));
        }
        if is_dir {
            let rel = join_rel(&parent_rel, &old_stem);
            let mut dirs = collect_nested_dirs_deepest_first(
                &files_to_delete,
                &format!("{}/{}", manifest.groups.outline, rel),
            );
            dirs.extend(collect_nested_dirs_deepest_first(
                &files_to_delete,
                &format!("{}/{}", manifest.groups.manuscript, rel),
            ));
            let outline_root_dir = WorkPath::new(format!("{}/{}", manifest.groups.outline, rel))?;
            if !dirs.contains(&outline_root_dir) {
                dirs.push(outline_root_dir);
            }
            let ms_root_dir = WorkPath::new(format!("{}/{}", manifest.groups.manuscript, rel))?;
            if work_root.exists_exact_case(&ms_root_dir)? && !dirs.contains(&ms_root_dir) {
                dirs.push(ms_root_dir);
            }
            for dir in dirs {
                steps.push(PlannedStep::DeleteDir { path: dir });
            }
        }

        let siblings = collect_outline_siblings(manifest, &active_files, &parent_rel);
        let remaining_titles: Vec<String> = siblings
            .iter()
            .filter(|s| comparison_key(&s.raw_stem) != comparison_key(&old_stem))
            .map(|s| resolve_sibling_display_title(work_root, s))
            .collect();
        let parent_index_path = if parent_rel.is_empty() {
            WorkPath::new(format!("{}/_大纲.md", manifest.groups.outline))?
        } else {
            WorkPath::new(format!("{}/{parent_rel}/_大纲.md", manifest.groups.outline))?
        };
        queue_parent_toc_update(
            &mut steps,
            work_root,
            &parent_index_path,
            &remaining_titles,
            None,
        )?;
    } else if let Some(rel) = strip_group_prefix(target_path.as_str(), &manifest.groups.guides) {
        let segments: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
        if segments.len() == 2 && segments[1].eq_ignore_ascii_case("SKILL.md") {
            let guide_dir = WorkPath::new(format!("{}/{}", manifest.groups.guides, segments[0]))?;
            steps.push(PlannedStep::DeleteDir { path: guide_dir });
        }
    }

    execute_op(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Delete,
            detail: Some(format!("删除：{}", target_path.as_str())),
            steps,
        },
    )?;
    scan_work(work_root, db, manifest)?;
    Ok(trashed)
}

/// 排序重编号：按传入的同级节点顺序重编 01-、02- 前缀，大纲与正文同步，并更新父目录区块。
pub fn reorder_outline_nodes(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    parent_path: Option<&WorkPath>,
    ordered_paths: &[WorkPath],
) -> Result<()> {
    let parent_rel = resolve_outline_parent_rel(manifest, parent_path)?;
    let active_files = list_active_files(db)?;
    let siblings = collect_outline_siblings(manifest, &active_files, &parent_rel);
    if siblings.is_empty() {
        return Ok(());
    }

    let mut ordered_siblings: Vec<&OutlineSibling> = Vec::with_capacity(ordered_paths.len());
    let mut seen_keys = HashSet::new();
    for path in ordered_paths {
        let Some((_, stem, _)) = parse_outline_or_manuscript_target(manifest, path) else {
            return Err(Error::InvalidPath("排序项不属于大纲或正文节点。".into()));
        };
        let key = comparison_key(&stem);
        let Some(found) = siblings.iter().find(|s| comparison_key(&s.raw_stem) == key) else {
            return Err(Error::InvalidPath(format!("未找到待排序节点：{path}")));
        };
        if seen_keys.insert(key) {
            ordered_siblings.push(found);
        }
    }
    if ordered_siblings.len() != siblings.len() {
        return Err(Error::InvalidPath("排序列表未覆盖全部同级节点。".into()));
    }

    let width = number_width_for_count(ordered_siblings.len());
    struct RenameMove {
        outline_old: Option<WorkPath>,
        outline_tmp: Option<WorkPath>,
        outline_new: Option<WorkPath>,
        ms_old: Option<WorkPath>,
        ms_tmp: Option<WorkPath>,
        ms_new: Option<WorkPath>,
    }

    let mut moves = Vec::new();
    for (idx, sib) in ordered_siblings.iter().enumerate() {
        let num = u16::try_from(idx + 1)
            .map_err(|_| Error::InvalidPath("节点数量超出编号上限。".into()))?;
        let new_stem = numbered_stem(num, width, &sib.display_name)?;
        if new_stem == sib.raw_stem {
            continue;
        }
        let old_rel = join_rel(&parent_rel, &sib.raw_stem);
        let new_rel = join_rel(&parent_rel, &new_stem);
        let tmp_token = ulid::Ulid::generate().to_string();
        let tmp_stem = format!(".__ren_{}.tmp", &tmp_token[..tmp_token.len().min(16)]);
        let tmp_rel = join_rel(&parent_rel, &tmp_stem);

        let (outline_old, outline_tmp, outline_new) = if sib.outline_path.is_some() {
            if sib.is_dir {
                (
                    Some(WorkPath::new(format!(
                        "{}/{old_rel}",
                        manifest.groups.outline
                    ))?),
                    Some(WorkPath::new(format!(
                        "{}/{tmp_rel}",
                        manifest.groups.outline
                    ))?),
                    Some(WorkPath::new(format!(
                        "{}/{new_rel}",
                        manifest.groups.outline
                    ))?),
                )
            } else {
                (
                    Some(WorkPath::new(format!(
                        "{}/{old_rel}.md",
                        manifest.groups.outline
                    ))?),
                    Some(WorkPath::new(format!(
                        "{}/{tmp_rel}.md",
                        manifest.groups.outline
                    ))?),
                    Some(WorkPath::new(format!(
                        "{}/{new_rel}.md",
                        manifest.groups.outline
                    ))?),
                )
            }
        } else {
            (None, None, None)
        };

        let ms_candidate = if sib.is_dir {
            WorkPath::new(format!("{}/{old_rel}", manifest.groups.manuscript))?
        } else {
            WorkPath::new(format!("{}/{old_rel}.md", manifest.groups.manuscript))?
        };
        let (ms_old, ms_tmp, ms_new) = if work_root.exists_exact_case(&ms_candidate)? {
            if sib.is_dir {
                (
                    Some(ms_candidate),
                    Some(WorkPath::new(format!(
                        "{}/{tmp_rel}",
                        manifest.groups.manuscript
                    ))?),
                    Some(WorkPath::new(format!(
                        "{}/{new_rel}",
                        manifest.groups.manuscript
                    ))?),
                )
            } else {
                (
                    Some(ms_candidate),
                    Some(WorkPath::new(format!(
                        "{}/{tmp_rel}.md",
                        manifest.groups.manuscript
                    ))?),
                    Some(WorkPath::new(format!(
                        "{}/{new_rel}.md",
                        manifest.groups.manuscript
                    ))?),
                )
            }
        } else {
            (None, None, None)
        };

        moves.push(RenameMove {
            outline_old,
            outline_tmp,
            outline_new,
            ms_old,
            ms_tmp,
            ms_new,
        });
    }

    if moves.is_empty() {
        return Ok(());
    }

    let mut steps = Vec::new();
    for m in &moves {
        if let (Some(old), Some(tmp)) = (&m.outline_old, &m.outline_tmp) {
            steps.push(PlannedStep::RenamePath {
                src_path: old.clone(),
                dst_path: tmp.clone(),
            });
        }
        if let (Some(old), Some(tmp)) = (&m.ms_old, &m.ms_tmp) {
            steps.push(PlannedStep::RenamePath {
                src_path: old.clone(),
                dst_path: tmp.clone(),
            });
        }
    }
    for m in &moves {
        if let (Some(tmp), Some(new)) = (&m.outline_tmp, &m.outline_new) {
            steps.push(PlannedStep::RenamePath {
                src_path: tmp.clone(),
                dst_path: new.clone(),
            });
        }
        if let (Some(tmp), Some(new)) = (&m.ms_tmp, &m.ms_new) {
            steps.push(PlannedStep::RenamePath {
                src_path: tmp.clone(),
                dst_path: new.clone(),
            });
        }
    }

    let ordered_titles: Vec<String> = ordered_siblings
        .iter()
        .map(|s| resolve_sibling_display_title(work_root, s))
        .collect();
    let parent_index_path = if parent_rel.is_empty() {
        WorkPath::new(format!("{}/_大纲.md", manifest.groups.outline))?
    } else {
        WorkPath::new(format!("{}/{parent_rel}/_大纲.md", manifest.groups.outline))?
    };
    queue_parent_toc_update(
        &mut steps,
        work_root,
        &parent_index_path,
        &ordered_titles,
        None,
    )?;

    execute_op(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Renumber,
            detail: Some("同级节点重编号排序".into()),
            steps,
        },
    )?;
    scan_work(work_root, db, manifest)?;
    Ok(())
}

/// 将节点移动到指定的目标父容器中（大纲与正文同步移动，且必须符合全书层级规则）。
pub fn move_node(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    source_path: &WorkPath,
    target_parent_path: Option<&WorkPath>,
) -> Result<MutationOutcome> {
    if manifest.levels.is_empty() {
        return Err(Error::InvalidPath("作品尚未配置层级规则。".into()));
    }
    let (src_parent_rel, src_stem, is_dir) =
        parse_outline_or_manuscript_target(manifest, source_path)
            .ok_or_else(|| Error::InvalidPath("源路径不属于大纲或正文节点。".into()))?;
    if src_stem.is_empty() {
        return Err(Error::InvalidPath("全书根节点不能移动。".into()));
    }

    let target_parent_rel = resolve_outline_parent_rel(manifest, target_parent_path)?;
    if src_parent_rel == target_parent_rel {
        return Err(Error::InvalidPath(
            "节点已在目标父目录下，无需移动。".into(),
        ));
    }

    let src_depth = if src_parent_rel.is_empty() {
        1usize
    } else {
        src_parent_rel.split('/').count() + 1
    };
    let target_parent_depth = if target_parent_rel.is_empty() {
        0usize
    } else {
        target_parent_rel.split('/').count()
    };

    // 关键层级规则：移动后节点所处深度必须保持不变（即目标父容器深度必须等于 src_depth - 1）
    if target_parent_depth + 1 != src_depth {
        return Err(Error::InvalidPath(
            "层级不匹配：全书采用统一层级结构，节点只能移动到同层级的其他合法父容器中。".into(),
        ));
    }

    let active_files = list_active_files(db)?;
    let src_siblings = collect_outline_siblings(manifest, &active_files, &src_parent_rel);
    let current_sib = src_siblings
        .iter()
        .find(|s| comparison_key(&s.raw_stem) == comparison_key(&src_stem))
        .ok_or_else(|| Error::InvalidPath("未找到要移动的源节点。".into()))?;
    let node_title = resolve_sibling_display_title(work_root, current_sib);

    let target_siblings = collect_outline_siblings(manifest, &active_files, &target_parent_rel);
    let target_key = comparison_key(&node_title);
    for sib in &target_siblings {
        let sib_title = resolve_sibling_display_title(work_root, sib);
        if comparison_key(&sib.display_name) == target_key
            || comparison_key(&sib_title) == target_key
        {
            return Err(Error::AlreadyExists);
        }
    }

    let next_count = target_siblings.len() + 1;
    let max_num = target_siblings
        .iter()
        .filter_map(|s| s.number)
        .max()
        .unwrap_or(0);
    let next_num = max_num
        .checked_add(1)
        .ok_or_else(|| Error::InvalidPath("目标父目录下节点编号已达上限。".into()))?;
    let required_width = number_width_for_count(next_count.max(usize::from(next_num)));
    let new_stem = numbered_stem(next_num, required_width, &node_title)?;

    let mut steps = Vec::new();
    let old_src_outline = if is_dir {
        WorkPath::new(format!(
            "{}/{}",
            manifest.groups.outline,
            join_rel(&src_parent_rel, &src_stem)
        ))?
    } else {
        WorkPath::new(format!(
            "{}/{}.md",
            manifest.groups.outline,
            join_rel(&src_parent_rel, &src_stem)
        ))?
    };

    let new_dst_outline = if is_dir {
        WorkPath::new(format!(
            "{}/{}",
            manifest.groups.outline,
            join_rel(&target_parent_rel, &new_stem)
        ))?
    } else {
        WorkPath::new(format!(
            "{}/{}.md",
            manifest.groups.outline,
            join_rel(&target_parent_rel, &new_stem)
        ))?
    };

    let target_outline_parent_dir = if target_parent_rel.is_empty() {
        manifest.groups.outline.clone()
    } else {
        format!("{}/{}", manifest.groups.outline, target_parent_rel)
    };
    queue_missing_dirs(&mut steps, work_root, &target_outline_parent_dir)?;
    push_rename_steps(&mut steps, old_src_outline, new_dst_outline.clone())?;

    let old_src_ms = if is_dir {
        WorkPath::new(format!(
            "{}/{}",
            manifest.groups.manuscript,
            join_rel(&src_parent_rel, &src_stem)
        ))?
    } else {
        WorkPath::new(format!(
            "{}/{}.md",
            manifest.groups.manuscript,
            join_rel(&src_parent_rel, &src_stem)
        ))?
    };
    if work_root.exists_exact_case(&old_src_ms)? {
        let target_ms_parent_dir = if target_parent_rel.is_empty() {
            manifest.groups.manuscript.clone()
        } else {
            format!("{}/{}", manifest.groups.manuscript, target_parent_rel)
        };
        queue_missing_dirs(&mut steps, work_root, &target_ms_parent_dir)?;
        let new_dst_ms = if is_dir {
            WorkPath::new(format!(
                "{}/{}",
                manifest.groups.manuscript,
                join_rel(&target_parent_rel, &new_stem)
            ))?
        } else {
            WorkPath::new(format!(
                "{}/{}.md",
                manifest.groups.manuscript,
                join_rel(&target_parent_rel, &new_stem)
            ))?
        };
        push_rename_steps(&mut steps, old_src_ms, new_dst_ms)?;
    }

    let src_parent_index = if src_parent_rel.is_empty() {
        WorkPath::new(format!("{}/_大纲.md", manifest.groups.outline))?
    } else {
        WorkPath::new(format!(
            "{}/{src_parent_rel}/_大纲.md",
            manifest.groups.outline
        ))?
    };
    let remaining_src_titles: Vec<String> = src_siblings
        .iter()
        .filter(|s| comparison_key(&s.raw_stem) != comparison_key(&src_stem))
        .map(|s| resolve_sibling_display_title(work_root, s))
        .collect();
    queue_parent_toc_update(
        &mut steps,
        work_root,
        &src_parent_index,
        &remaining_src_titles,
        None,
    )?;

    let target_parent_index = if target_parent_rel.is_empty() {
        WorkPath::new(format!("{}/_大纲.md", manifest.groups.outline))?
    } else {
        WorkPath::new(format!(
            "{}/{target_parent_rel}/_大纲.md",
            manifest.groups.outline
        ))?
    };
    let mut target_titles: Vec<String> = target_siblings
        .iter()
        .map(|s| resolve_sibling_display_title(work_root, s))
        .collect();
    target_titles.push(node_title.clone());
    queue_parent_toc_update(
        &mut steps,
        work_root,
        &target_parent_index,
        &target_titles,
        None,
    )?;

    let old_rel = join_rel(&src_parent_rel, &src_stem);
    let new_rel = join_rel(&target_parent_rel, &new_stem);
    let renamed_targets =
        collect_outline_renamed_targets(manifest, &active_files, &old_rel, &new_rel, is_dir, None)?;
    append_link_rewrite_steps(
        &mut steps,
        work_root,
        db,
        manifest,
        &active_files,
        &renamed_targets,
    )?;

    execute_op(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Rename,
            detail: Some(format!("移动节点：{node_title}")),
            steps,
        },
    )?;
    scan_work(work_root, db, manifest)?;

    let abs_path = work_root
        .path()
        .join(new_dst_outline.to_relative_path_buf());
    Ok(MutationOutcome {
        target_path: new_dst_outline,
        path_length_warning: should_warn_path_length(&abs_path.to_string_lossy()),
    })
}

/// 更新作品层级定义。无大纲内容时可自由设置层级；有内容时只允许重命名或调整编号样式。
pub fn update_level_definitions(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &mut Manifest,
    new_levels: Vec<LevelDef>,
) -> Result<()> {
    zembla_core::work::validate_levels(&new_levels)?;
    let active_files = list_active_files(db)?;
    let root_outline = format!("{}/_大纲.md", manifest.groups.outline);
    let has_content = active_files.iter().any(|f| {
        (f.kind == FileKind::Outline && !f.path.as_str().eq_ignore_ascii_case(&root_outline))
            || f.kind == FileKind::Manuscript
    });

    if has_content {
        if new_levels.len() != manifest.levels.len() {
            return Err(Error::InvalidPath(
                "作品已有大纲或正文内容，不能直接增删层级数量；请使用层级插入或删除全书迁移功能。"
                    .into(),
            ));
        }
        for (old_l, new_l) in manifest.levels.iter().zip(new_levels.iter()) {
            if old_l.key != new_l.key {
                return Err(Error::InvalidPath(
                    "已有作品内容时不能修改层级标识（key）。".into(),
                ));
            }
        }
    }

    let mut next_manifest = manifest.clone();
    next_manifest.levels = new_levels;
    let old_bytes = serde_json::to_vec_pretty(manifest)?;
    let mut next_bytes = serde_json::to_vec_pretty(&next_manifest)?;
    next_bytes.push(b'\n');

    let steps = vec![PlannedStep::WriteFile {
        path: WorkPath::new("zembla.json")?,
        prev_bytes: Some(old_bytes),
        next_bytes,
    }];

    execute_op(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Rename,
            detail: Some("更新层级定义".into()),
            steps,
        },
    )?;

    *manifest = next_manifest;
    scan_work(work_root, db, manifest)?;
    Ok(())
}

/// 预览插入全书层级的影响范围与搬迁计划。
pub fn preview_insert_level(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    insert_index: usize,
    new_level: LevelDef,
    default_container_name: &str,
) -> Result<InsertLevelPreview> {
    validate_display_name(default_container_name)?;
    let trimmed_container = default_container_name.trim();

    if manifest.levels.is_empty() {
        if insert_index != 0 {
            return Err(Error::InvalidPath(
                "空白作品插入层级起始索引必须为 0。".into(),
            ));
        }
        return Ok(InsertLevelPreview {
            before_levels: manifest.levels.clone(),
            after_levels: vec![new_level],
            affected_volumes: Vec::new(),
            moved_chapters_count: 0,
            plans: Vec::new(),
            warnings: Vec::new(),
        });
    }

    if insert_index == 0 {
        return Err(Error::InvalidPath("暂不支持在最顶层之前插入层级。".into()));
    }
    if insert_index > manifest.levels.len() {
        return Err(Error::InvalidPath("插入层级位置超出有效范围。".into()));
    }
    if insert_index == manifest.levels.len() {
        return Err(Error::InvalidPath(
            "已有内容时不能在最末叶子层之后追加层级，以避免叶子文件转换为文件夹造成结构破坏。"
                .into(),
        ));
    }

    let mut after_levels = manifest.levels.clone();
    after_levels.insert(insert_index, new_level.clone());
    zembla_core::work::validate_levels(&after_levels)?;

    let active_files = list_active_files(db)?;
    let top_siblings = collect_outline_siblings(manifest, &active_files, "");
    let mut affected_volumes = Vec::new();
    let mut plans = Vec::new();
    let mut total_moved_chapters = 0usize;
    let mut warnings = Vec::new();

    let default_stem = numbered_stem(1, 2, trimmed_container)?;

    for vol in &top_siblings {
        if !vol.is_dir {
            continue;
        }
        let vol_rel = &vol.raw_stem;
        let vol_siblings = collect_outline_siblings(manifest, &active_files, vol_rel);
        let chapters: Vec<&OutlineSibling> = vol_siblings.iter().filter(|s| !s.is_dir).collect();
        if chapters.is_empty() {
            continue;
        }

        affected_volumes.push(vol.display_name.clone());
        let mut chapter_plans = Vec::new();

        let target_container_rel = join_rel(vol_rel, &default_stem);
        let target_container_dir = format!("{}/{}", manifest.groups.outline, target_container_rel);

        for ch in chapters {
            let ch_src_outline =
                format!("{}/{}/{}.md", manifest.groups.outline, vol_rel, ch.raw_stem);
            let ch_dst_outline = format!("{}/{}.md", target_container_dir, ch.raw_stem);
            let ch_src_ms = format!(
                "{}/{}/{}.md",
                manifest.groups.manuscript, vol_rel, ch.raw_stem
            );
            let ms_exists = work_root.exists_exact_case(&WorkPath::new(&ch_src_ms)?)?;
            let (src_ms, dst_ms) = if ms_exists {
                (
                    Some(ch_src_ms),
                    Some(format!(
                        "{}/{}/{}.md",
                        manifest.groups.manuscript, target_container_rel, ch.raw_stem
                    )),
                )
            } else {
                (None, None)
            };

            chapter_plans.push(MovedChapterPlan {
                chapter_title: ch.display_name.clone(),
                source_outline_path: ch_src_outline,
                target_outline_path: ch_dst_outline,
                source_manuscript_path: src_ms,
                target_manuscript_path: dst_ms,
            });
            total_moved_chapters += 1;
        }

        plans.push(InsertLevelStepPlan {
            volume_name: vol.display_name.clone(),
            volume_outline_path: format!("{}/{}/_大纲.md", manifest.groups.outline, vol_rel),
            default_container_name: trimmed_container.to_owned(),
            default_container_outline_dir: target_container_dir,
            chapters: chapter_plans,
        });
    }

    if affected_volumes.is_empty() {
        warnings.push("当前作品各卷尚无章节内容，插入层级后将直接更新全书层级规则。".into());
    }

    Ok(InsertLevelPreview {
        before_levels: manifest.levels.clone(),
        after_levels,
        affected_volumes,
        moved_chapters_count: total_moved_chapters,
        plans,
        warnings,
    })
}

/// 执行插入全书层级操作，保持全部已有章节顺序并同步正文。
pub fn execute_insert_level(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &mut Manifest,
    insert_index: usize,
    new_level: LevelDef,
    default_container_name: &str,
) -> Result<InsertLevelPreview> {
    let preview = preview_insert_level(
        work_root,
        db,
        manifest,
        insert_index,
        new_level.clone(),
        default_container_name,
    )?;

    let mut steps = Vec::new();
    let trimmed_container = default_container_name.trim();

    for plan in &preview.plans {
        let container_outline_dir = WorkPath::new(&plan.default_container_outline_dir)?;
        queue_missing_dirs(&mut steps, work_root, container_outline_dir.as_str())?;

        let container_outline_index =
            WorkPath::new(format!("{}/_大纲.md", plan.default_container_outline_dir))?;
        let initial_outline_md = build_initial_outline_md(trimmed_container, false, true);
        steps.push(PlannedStep::CreateFile {
            path: container_outline_index.clone(),
            bytes: initial_outline_md.into_bytes(),
        });

        let mut moved_titles = Vec::with_capacity(plan.chapters.len());
        for ch in &plan.chapters {
            moved_titles.push(ch.chapter_title.clone());
            let src_out = WorkPath::new(&ch.source_outline_path)?;
            let dst_out = WorkPath::new(&ch.target_outline_path)?;
            push_rename_steps(&mut steps, src_out, dst_out)?;

            if let (Some(src_ms_str), Some(dst_ms_str)) =
                (&ch.source_manuscript_path, &ch.target_manuscript_path)
            {
                let src_ms = WorkPath::new(src_ms_str)?;
                let dst_ms = WorkPath::new(dst_ms_str)?;
                if let Some((parent_ms, _)) = dst_ms_str.rsplit_once('/') {
                    queue_missing_dirs(&mut steps, work_root, parent_ms)?;
                }
                push_rename_steps(&mut steps, src_ms, dst_ms)?;
            }
        }

        queue_parent_toc_update(
            &mut steps,
            work_root,
            &container_outline_index,
            &moved_titles,
            None,
        )?;

        let vol_index = WorkPath::new(&plan.volume_outline_path)?;
        queue_parent_toc_update(
            &mut steps,
            work_root,
            &vol_index,
            &[trimmed_container.to_owned()],
            None,
        )?;
    }

    let mut next_manifest = manifest.clone();
    next_manifest.levels = preview.after_levels.clone();
    let old_manifest_bytes = serde_json::to_vec_pretty(manifest)?;
    let mut next_manifest_bytes = serde_json::to_vec_pretty(&next_manifest)?;
    next_manifest_bytes.push(b'\n');
    steps.push(PlannedStep::WriteFile {
        path: WorkPath::new("zembla.json")?,
        prev_bytes: Some(old_manifest_bytes),
        next_bytes: next_manifest_bytes,
    });

    execute_op(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Rename,
            detail: Some(format!("全书插入层级：{}", new_level.name)),
            steps,
        },
    )?;

    *manifest = next_manifest;
    scan_work(work_root, db, manifest)?;
    Ok(preview)
}

/// 预览删除全书某个中间层级的影响范围与章节提升计划。
pub fn preview_remove_level(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    remove_index: usize,
) -> Result<RemoveLevelPreview> {
    if manifest.levels.len() <= 1 {
        return Err(Error::InvalidPath(
            "作品层级不足，无法继续删除层级。".into(),
        ));
    }
    if remove_index == 0 {
        return Err(Error::InvalidPath("暂不支持删除作品最顶层。".into()));
    }
    if remove_index >= manifest.levels.len() - 1 {
        return Err(Error::InvalidPath(
            "暂不支持删除叶子章节层级；如需删除具体章节，请在作品结构中删除章节节点。".into(),
        ));
    }

    let removed_level = manifest.levels[remove_index].clone();
    let mut after_levels = manifest.levels.clone();
    after_levels.remove(remove_index);
    zembla_core::work::validate_levels(&after_levels)?;

    let active_files = list_active_files(db)?;
    let top_siblings = collect_outline_siblings(manifest, &active_files, "");
    let mut affected_containers = Vec::new();
    let mut plans = Vec::new();
    let mut preserved_outlines = Vec::new();
    let mut conflicts = Vec::new();
    let mut total_promoted_chapters = 0usize;

    for vol in &top_siblings {
        if !vol.is_dir {
            continue;
        }
        let vol_rel = &vol.raw_stem;
        let middle_siblings = collect_outline_siblings(manifest, &active_files, vol_rel);
        let containers: Vec<&OutlineSibling> =
            middle_siblings.iter().filter(|s| s.is_dir).collect();
        if containers.is_empty() {
            continue;
        }

        let mut vol_removed_containers = Vec::new();
        let mut vol_promoted_chapters = Vec::new();
        let mut seen_chapter_titles = HashSet::new();

        let mut raw_chapters: Vec<(OutlineSibling, String, String)> = Vec::new();
        for cont in &containers {
            vol_removed_containers.push(cont.display_name.clone());
            affected_containers.push(format!("{}/{}", vol.display_name, cont.display_name));
            let cont_rel = join_rel(vol_rel, &cont.raw_stem);
            let cont_outline_path = format!("{}/{}/_大纲.md", manifest.groups.outline, cont_rel);

            let dest_archive = format!(
                "{}/归档大纲/{}_{}__大纲.md",
                manifest.groups.materials, vol.raw_stem, cont.raw_stem
            );
            let snippet = if let Ok(bytes) = work_root.read(&WorkPath::new(&cont_outline_path)?) {
                let text = String::from_utf8_lossy(&bytes);
                let parsed = parse_outline(&text);
                if parsed.overview.trim().is_empty() {
                    "（无自由概述内容）".into()
                } else {
                    parsed.overview
                }
            } else {
                "（未找到大纲文件）".into()
            };

            preserved_outlines.push(PreservedOutlineInfo {
                container_name: cont.display_name.clone(),
                outline_path: cont_outline_path,
                destination_archive_path: dest_archive,
                summary_snippet: snippet,
            });

            let ch_siblings = collect_outline_siblings(manifest, &active_files, &cont_rel);
            for ch in ch_siblings.into_iter().filter(|s| !s.is_dir) {
                let title = ch.display_name.clone();
                let key = comparison_key(&title);
                if !seen_chapter_titles.insert(key) {
                    conflicts.push(format!(
                        "卷「{}」下存在重名章节「{}」，合并提升时会产生冲突，请先重命名。",
                        vol.display_name, title
                    ));
                }
                let raw_stem = ch.raw_stem.clone();
                raw_chapters.push((ch, cont_rel.clone(), raw_stem));
            }
        }

        let total_count = raw_chapters.len();
        let width = number_width_for_count(total_count);
        for (idx, (ch, cont_rel, raw_stem)) in raw_chapters.into_iter().enumerate() {
            let next_num = u16::try_from(idx + 1).unwrap_or(1);
            let new_stem = numbered_stem(next_num, width, &ch.display_name)?;
            let src_out = format!("{}/{}/{}.md", manifest.groups.outline, cont_rel, raw_stem);
            let dst_out = format!("{}/{}/{}.md", manifest.groups.outline, vol_rel, new_stem);

            let src_ms = format!(
                "{}/{}/{}.md",
                manifest.groups.manuscript, cont_rel, raw_stem
            );
            let ms_exists = work_root.exists_exact_case(&WorkPath::new(&src_ms)?)?;
            let (s_ms, d_ms) = if ms_exists {
                (
                    Some(src_ms),
                    Some(format!(
                        "{}/{}/{}.md",
                        manifest.groups.manuscript, vol_rel, new_stem
                    )),
                )
            } else {
                (None, None)
            };

            vol_promoted_chapters.push(PromotedChapterPlan {
                chapter_title: ch.display_name.clone(),
                source_outline_path: src_out,
                target_outline_path: dst_out,
                source_manuscript_path: s_ms,
                target_manuscript_path: d_ms,
            });
            total_promoted_chapters += 1;
        }

        plans.push(RemoveLevelStepPlan {
            volume_name: vol.display_name.clone(),
            removed_containers: vol_removed_containers,
            chapters: vol_promoted_chapters,
        });
    }

    Ok(RemoveLevelPreview {
        before_levels: manifest.levels.clone(),
        after_levels,
        removed_level,
        affected_containers,
        promoted_chapters_count: total_promoted_chapters,
        plans,
        preserved_outlines,
        conflicts,
    })
}

/// 执行删除全书某个中间层级操作，将下属章节顺序提升到父层，安全保留大纲内容。
pub fn execute_remove_level(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &mut Manifest,
    remove_index: usize,
) -> Result<RemoveLevelPreview> {
    let preview = preview_remove_level(work_root, db, manifest, remove_index)?;
    if !preview.conflicts.is_empty() {
        return Err(Error::InvalidPath(preview.conflicts.join("；")));
    }

    let mut steps = Vec::new();
    let active_files = list_active_files(db)?;
    let top_siblings = collect_outline_siblings(manifest, &active_files, "");

    for item in &preview.preserved_outlines {
        let src_out_wp = WorkPath::new(&item.outline_path)?;
        if let Ok(raw_bytes) = work_root.read(&src_out_wp) {
            let archive_wp = WorkPath::new(&item.destination_archive_path)?;
            if let Some((parent_dir, _)) = item.destination_archive_path.rsplit_once('/') {
                queue_missing_dirs(&mut steps, work_root, parent_dir)?;
            }
            steps.push(PlannedStep::CreateFile {
                path: archive_wp,
                bytes: raw_bytes,
            });
        }
    }

    for plan in &preview.plans {
        let vol_sib = top_siblings
            .iter()
            .find(|s| s.display_name == plan.volume_name)
            .ok_or_else(|| Error::InvalidPath(format!("未找到卷：{}", plan.volume_name)))?;
        let vol_rel = &vol_sib.raw_stem;

        let mut promoted_titles = Vec::with_capacity(plan.chapters.len());
        for ch in &plan.chapters {
            promoted_titles.push(ch.chapter_title.clone());
            let src_out = WorkPath::new(&ch.source_outline_path)?;
            let dst_out = WorkPath::new(&ch.target_outline_path)?;
            push_rename_steps(&mut steps, src_out, dst_out)?;

            if let (Some(s_ms), Some(d_ms)) =
                (&ch.source_manuscript_path, &ch.target_manuscript_path)
            {
                let src_ms = WorkPath::new(s_ms)?;
                let dst_ms = WorkPath::new(d_ms)?;
                push_rename_steps(&mut steps, src_ms, dst_ms)?;
            }
        }

        for cont_name in &plan.removed_containers {
            let cont_siblings = collect_outline_siblings(manifest, &active_files, vol_rel);
            if let Some(cont_sib) = cont_siblings.iter().find(|s| s.display_name == *cont_name) {
                let cont_rel = join_rel(vol_rel, &cont_sib.raw_stem);
                let cont_out_dir =
                    WorkPath::new(format!("{}/{}", manifest.groups.outline, cont_rel))?;
                steps.push(PlannedStep::DeleteDir { path: cont_out_dir });

                let cont_ms_dir =
                    WorkPath::new(format!("{}/{}", manifest.groups.manuscript, cont_rel))?;
                if work_root.exists_exact_case(&cont_ms_dir)? {
                    steps.push(PlannedStep::DeleteDir { path: cont_ms_dir });
                }
            }
        }

        let vol_index_path =
            WorkPath::new(format!("{}/{}/_大纲.md", manifest.groups.outline, vol_rel))?;
        queue_parent_toc_update(
            &mut steps,
            work_root,
            &vol_index_path,
            &promoted_titles,
            None,
        )?;
    }

    let mut next_manifest = manifest.clone();
    next_manifest.levels = preview.after_levels.clone();
    let old_manifest_bytes = serde_json::to_vec_pretty(manifest)?;
    let mut next_manifest_bytes = serde_json::to_vec_pretty(&next_manifest)?;
    next_manifest_bytes.push(b'\n');
    steps.push(PlannedStep::WriteFile {
        path: WorkPath::new("zembla.json")?,
        prev_bytes: Some(old_manifest_bytes),
        next_bytes: next_manifest_bytes,
    });

    execute_op(
        work_root,
        db,
        OpPlan {
            kind: OpKind::Delete,
            detail: Some(format!("全书删除层级：{}", preview.removed_level.name)),
            steps,
        },
    )?;

    *manifest = next_manifest;
    scan_work(work_root, db, manifest)?;
    Ok(preview)
}

struct OutlineSibling {
    raw_stem: String,
    number: Option<u16>,
    display_name: String,
    is_dir: bool,
    outline_path: Option<WorkPath>,
    manuscript_path: Option<WorkPath>,
}

fn resolve_outline_parent_rel(
    manifest: &Manifest,
    parent_path: Option<&WorkPath>,
) -> Result<String> {
    let Some(path) = parent_path else {
        return Ok(String::new());
    };
    let rel = strip_group_prefix(path.as_str(), &manifest.groups.outline)
        .or_else(|| strip_group_prefix(path.as_str(), &manifest.groups.manuscript))
        .ok_or_else(|| Error::InvalidPath("父路径不属于大纲或正文分组。".into()))?;
    let trimmed = rel.trim_end_matches('/');
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("_大纲.md") {
        return Ok(String::new());
    }
    if let Some(dir_part) = trimmed.strip_suffix("/_大纲.md") {
        return Ok(dir_part.to_owned());
    }
    if ends_with_ascii_ci(trimmed, ".md") {
        return Err(Error::InvalidPath("叶子章节下不能创建子节点。".into()));
    }
    Ok(trimmed.to_owned())
}

fn parse_outline_or_manuscript_target(
    manifest: &Manifest,
    target_path: &WorkPath,
) -> Option<(String, String, bool)> {
    let rel = strip_group_prefix(target_path.as_str(), &manifest.groups.outline)
        .or_else(|| strip_group_prefix(target_path.as_str(), &manifest.groups.manuscript))?;
    let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    if segs.is_empty() {
        return None;
    }
    if segs.len() == 1 && segs[0].eq_ignore_ascii_case("_大纲.md") {
        return Some((String::new(), String::new(), true));
    }
    if segs
        .last()
        .is_some_and(|s| s.eq_ignore_ascii_case("_大纲.md"))
    {
        let dir_name = segs[segs.len() - 2];
        let parent_rel = segs[..segs.len() - 2].join("/");
        return Some((parent_rel, dir_name.to_owned(), true));
    }
    let last = segs[segs.len() - 1];
    let stem = if ends_with_ascii_ci(last, ".md") {
        &last[..last.len() - 3]
    } else {
        last
    };
    let parent_rel = segs[..segs.len() - 1].join("/");
    let is_dir = !ends_with_ascii_ci(last, ".md");
    Some((parent_rel, stem.to_owned(), is_dir))
}

fn collect_outline_siblings(
    manifest: &Manifest,
    active_files: &[IndexedFile],
    parent_rel: &str,
) -> Vec<OutlineSibling> {
    let mut map: BTreeMap<String, OutlineSibling> = BTreeMap::new();

    for file in active_files {
        let (is_outline, rel) = match file.kind {
            FileKind::Outline => (
                true,
                strip_group_prefix(file.path.as_str(), &manifest.groups.outline),
            ),
            FileKind::Manuscript => (
                false,
                strip_group_prefix(file.path.as_str(), &manifest.groups.manuscript),
            ),
            _ => continue,
        };
        let Some(rel) = rel else { continue };
        let sub = if parent_rel.is_empty() {
            rel
        } else {
            let prefix = format!("{parent_rel}/");
            let Some(rest) = strip_ci_prefix(rel, &prefix) else {
                continue;
            };
            rest
        };

        let segs: Vec<&str> = sub.split('/').filter(|s| !s.is_empty()).collect();
        if segs.is_empty() {
            continue;
        }
        if segs.len() == 1 {
            if segs[0].eq_ignore_ascii_case("_大纲.md") || !ends_with_ascii_ci(segs[0], ".md") {
                continue;
            }
            let stem = &segs[0][..segs[0].len() - 3];
            let (number, display_name) = split_stem_number(stem);
            let key = format!("file:{}", comparison_key(stem));
            let entry = map.entry(key).or_insert_with(|| OutlineSibling {
                raw_stem: stem.to_owned(),
                number,
                display_name: display_name.to_owned(),
                is_dir: false,
                outline_path: None,
                manuscript_path: None,
            });
            if is_outline {
                entry.outline_path = Some(file.path.clone());
            } else {
                entry.manuscript_path = Some(file.path.clone());
            }
        } else {
            let dir_name = segs[0];
            let (number, display_name) = split_stem_number(dir_name);
            let key = format!("dir:{}", comparison_key(dir_name));
            let entry = map.entry(key).or_insert_with(|| OutlineSibling {
                raw_stem: dir_name.to_owned(),
                number,
                display_name: display_name.to_owned(),
                is_dir: true,
                outline_path: None,
                manuscript_path: None,
            });
            if is_outline && segs.len() == 2 && segs[1].eq_ignore_ascii_case("_大纲.md") {
                entry.outline_path = Some(file.path.clone());
            } else if !is_outline && entry.manuscript_path.is_none() {
                let rel_dir = join_rel(parent_rel, dir_name);
                if let Ok(wp) = WorkPath::new(format!("{}/{}", manifest.groups.manuscript, rel_dir))
                {
                    entry.manuscript_path = Some(wp);
                }
            }
        }
    }

    let mut list: Vec<OutlineSibling> = map.into_values().collect();
    list.sort_by(|a, b| compare_node_stems(&a.raw_stem, &b.raw_stem));
    list
}

fn resolve_sibling_display_title(work_root: &WorkRoot, sib: &OutlineSibling) -> String {
    let summary_path = if sib.is_dir {
        sib.outline_path.as_ref()
    } else {
        sib.outline_path.as_ref().or(sib.manuscript_path.as_ref())
    };
    if let Some(path) = summary_path
        && let Ok(bytes) = work_root.read_head(path, 4096)
    {
        let head = String::from_utf8_lossy(&bytes);
        if let Some(title) = extract_frontmatter_summary(&head).title {
            return title;
        }
    }
    sib.display_name.clone()
}

fn push_sibling_rename_steps(
    steps: &mut Vec<PlannedStep>,
    manifest: &Manifest,
    parent_rel: &str,
    sib: &OutlineSibling,
    new_stem: &str,
) -> Result<()> {
    let old_rel = join_rel(parent_rel, &sib.raw_stem);
    let new_rel = join_rel(parent_rel, new_stem);

    if sib.is_dir {
        let old_outline_dir = WorkPath::new(format!("{}/{old_rel}", manifest.groups.outline))?;
        let new_outline_dir = WorkPath::new(format!("{}/{new_rel}", manifest.groups.outline))?;
        push_rename_steps(steps, old_outline_dir, new_outline_dir)?;

        let old_ms_dir = WorkPath::new(format!("{}/{old_rel}", manifest.groups.manuscript))?;
        let new_ms_dir = WorkPath::new(format!("{}/{new_rel}", manifest.groups.manuscript))?;
        if sib.manuscript_path.is_some() {
            push_rename_steps(steps, old_ms_dir, new_ms_dir)?;
        }
    } else {
        if let Some(outline_old) = &sib.outline_path {
            let outline_new = WorkPath::new(format!("{}/{new_rel}.md", manifest.groups.outline))?;
            push_rename_steps(steps, outline_old.clone(), outline_new)?;
        }
        if let Some(ms_old) = &sib.manuscript_path {
            let ms_new = WorkPath::new(format!("{}/{new_rel}.md", manifest.groups.manuscript))?;
            push_rename_steps(steps, ms_old.clone(), ms_new)?;
        }
    }
    Ok(())
}

fn queue_parent_toc_update(
    steps: &mut Vec<PlannedStep>,
    work_root: &WorkRoot,
    parent_index_path: &WorkPath,
    ordered_titles: &[String],
    renamed: Option<(&str, &str)>,
) -> Result<()> {
    if !work_root.exists_exact_case(parent_index_path)? {
        return Ok(());
    }
    let bytes = work_root.read(parent_index_path)?;
    let raw = String::from_utf8(bytes)
        .map_err(|_| Error::InvalidPath("上级大纲文件不是有效的 UTF-8 文本。".into()))?;
    let inputs: Vec<TocChildInput<'_>> = ordered_titles
        .iter()
        .map(|title| match renamed {
            Some((new_t, old_t)) if title == new_t => TocChildInput::renamed(title.as_str(), old_t),
            _ => TocChildInput::new(title.as_str()),
        })
        .collect();
    let regen = regenerate_toc(&raw, &inputs)?;
    if regen.content != raw {
        steps.push(PlannedStep::WriteFile {
            path: parent_index_path.clone(),
            prev_bytes: Some(raw.into_bytes()),
            next_bytes: regen.content.into_bytes(),
        });
    }
    Ok(())
}

fn queue_missing_dirs(
    steps: &mut Vec<PlannedStep>,
    work_root: &WorkRoot,
    dir_path: &str,
) -> Result<()> {
    let segs: Vec<&str> = dir_path.split('/').filter(|s| !s.is_empty()).collect();
    let mut cur = String::new();
    for seg in segs {
        if cur.is_empty() {
            cur.push_str(seg);
        } else {
            cur.push('/');
            cur.push_str(seg);
        }
        let wp = WorkPath::new(&cur)?;
        let already_queued = steps.iter().any(|s| match s {
            PlannedStep::CreateDir { path } => path == &wp,
            _ => false,
        });
        if !already_queued && !work_root.exists_exact_case(&wp)? {
            steps.push(PlannedStep::CreateDir { path: wp });
        }
    }
    Ok(())
}

fn collect_delete_file_paths(
    manifest: &Manifest,
    active_files: &[IndexedFile],
    target_path: &WorkPath,
) -> Vec<WorkPath> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    let mut push_unique = |p: WorkPath| {
        if seen.insert(p.as_str().to_owned()) {
            out.push(p);
        }
    };

    if let Some((parent_rel, old_stem, is_dir)) =
        parse_outline_or_manuscript_target(manifest, target_path)
    {
        if old_stem.is_empty() {
            return out;
        }
        let rel = join_rel(&parent_rel, &old_stem);
        if is_dir {
            let out_prefix = format!("{}/{}/", manifest.groups.outline, rel);
            let ms_prefix = format!("{}/{}/", manifest.groups.manuscript, rel);
            for file in active_files {
                let s = file.path.as_str();
                if strip_ci_prefix(s, &out_prefix).is_some()
                    || strip_ci_prefix(s, &ms_prefix).is_some()
                {
                    push_unique(file.path.clone());
                }
            }
        } else {
            let out_target = format!("{}/{}.md", manifest.groups.outline, rel);
            let ms_target = format!("{}/{}.md", manifest.groups.manuscript, rel);
            for file in active_files {
                if comparison_key(file.path.as_str()) == comparison_key(&out_target)
                    || comparison_key(file.path.as_str()) == comparison_key(&ms_target)
                {
                    push_unique(file.path.clone());
                }
            }
        }
    } else if let Some(rel) = strip_group_prefix(target_path.as_str(), &manifest.groups.guides)
        && let Some((guide_name, _)) = rel.split_once('/')
    {
        let guide_prefix = format!("{}/{}/", manifest.groups.guides, guide_name);
        for file in active_files {
            if strip_ci_prefix(file.path.as_str(), &guide_prefix).is_some() {
                push_unique(file.path.clone());
            }
        }
    } else {
        for file in active_files {
            if comparison_key(file.path.as_str()) == comparison_key(target_path.as_str()) {
                push_unique(file.path.clone());
            }
        }
        let dir_prefix = format!("{}/", target_path.as_str());
        for file in active_files {
            if strip_ci_prefix(file.path.as_str(), &dir_prefix).is_some() {
                push_unique(file.path.clone());
            }
        }
    }

    out
}

fn collect_nested_dirs_deepest_first(files: &[WorkPath], root_dir: &str) -> Vec<WorkPath> {
    let prefix = format!("{root_dir}/");
    let mut dirs = HashSet::new();
    for file in files {
        let Some(rest) = strip_ci_prefix(file.as_str(), &prefix) else {
            continue;
        };
        let mut cur = root_dir.to_owned();
        let segs: Vec<&str> = rest.split('/').collect();
        for seg in segs.iter().take(segs.len().saturating_sub(1)) {
            cur.push('/');
            cur.push_str(seg);
            dirs.insert(cur.clone());
        }
    }
    let mut sorted: Vec<String> = dirs.into_iter().collect();
    sorted.sort_by(|a, b| {
        b.split('/')
            .count()
            .cmp(&a.split('/').count())
            .then_with(|| b.cmp(a))
    });
    sorted
        .into_iter()
        .filter_map(|d| WorkPath::new(d).ok())
        .collect()
}

#[derive(Debug, Clone)]
struct RenamedFileTarget {
    file_id: String,
    old_path: WorkPath,
    new_path: WorkPath,
    new_kind: FileKind,
    title_override: Option<String>,
}

fn collect_outline_renamed_targets(
    manifest: &Manifest,
    active_files: &[IndexedFile],
    old_rel: &str,
    new_rel: &str,
    is_dir: bool,
    renamed_display_name: Option<&str>,
) -> Result<Vec<RenamedFileTarget>> {
    let mut targets = Vec::new();
    if is_dir {
        let out_old_prefix = format!("{}/{}/", manifest.groups.outline, old_rel);
        let ms_old_prefix = format!("{}/{}/", manifest.groups.manuscript, old_rel);
        let out_self = format!("{}/{}/_大纲.md", manifest.groups.outline, old_rel);
        for file in active_files {
            let s = file.path.as_str();
            if let Some(rest) = strip_ci_prefix(s, &out_old_prefix) {
                let new_path =
                    WorkPath::new(format!("{}/{new_rel}/{rest}", manifest.groups.outline))?;
                let is_self = comparison_key(s) == comparison_key(&out_self);
                targets.push(RenamedFileTarget {
                    file_id: file.id.clone(),
                    old_path: file.path.clone(),
                    new_path,
                    new_kind: file.kind,
                    title_override: if is_self {
                        renamed_display_name.map(ToOwned::to_owned)
                    } else {
                        None
                    },
                });
            } else if let Some(rest) = strip_ci_prefix(s, &ms_old_prefix) {
                let new_path =
                    WorkPath::new(format!("{}/{new_rel}/{rest}", manifest.groups.manuscript))?;
                targets.push(RenamedFileTarget {
                    file_id: file.id.clone(),
                    old_path: file.path.clone(),
                    new_path,
                    new_kind: file.kind,
                    title_override: None,
                });
            }
        }
    } else {
        let out_old = format!("{}/{}.md", manifest.groups.outline, old_rel);
        let ms_old = format!("{}/{}.md", manifest.groups.manuscript, old_rel);
        for file in active_files {
            let s = file.path.as_str();
            if comparison_key(s) == comparison_key(&out_old) {
                let new_path = WorkPath::new(format!("{}/{new_rel}.md", manifest.groups.outline))?;
                targets.push(RenamedFileTarget {
                    file_id: file.id.clone(),
                    old_path: file.path.clone(),
                    new_path,
                    new_kind: file.kind,
                    title_override: renamed_display_name.map(ToOwned::to_owned),
                });
            } else if comparison_key(s) == comparison_key(&ms_old) {
                let new_path =
                    WorkPath::new(format!("{}/{new_rel}.md", manifest.groups.manuscript))?;
                targets.push(RenamedFileTarget {
                    file_id: file.id.clone(),
                    old_path: file.path.clone(),
                    new_path,
                    new_kind: file.kind,
                    title_override: renamed_display_name.map(ToOwned::to_owned),
                });
            }
        }
    }
    Ok(targets)
}

fn queue_renamed_frontmatter_title_updates(
    steps: &mut Vec<PlannedStep>,
    work_root: &WorkRoot,
    renamed_targets: &mut [RenamedFileTarget],
    new_display_name: &str,
) -> Result<()> {
    for target in renamed_targets.iter_mut() {
        if target.title_override.is_none() {
            continue;
        }
        if !ends_with_ascii_ci(target.old_path.as_str(), ".md") {
            continue;
        }
        let Ok(bytes) = work_root.read(&target.old_path) else {
            continue;
        };
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        if let Some(updated) = zembla_core::tree::update_frontmatter_title(text, new_display_name) {
            steps.push(PlannedStep::WriteFile {
                path: target.new_path.clone(),
                prev_bytes: Some(bytes),
                next_bytes: updated.into_bytes(),
            });
        }
    }
    Ok(())
}

fn build_link_index_from_files(
    work_root: &WorkRoot,
    manifest: &Manifest,
    active_files: &[IndexedFile],
) -> LinkTargetIndex {
    let mut entries = Vec::with_capacity(active_files.len());
    for file in active_files {
        let fm = if ends_with_ascii_ci(file.path.as_str(), ".md") {
            work_root
                .read_head(&file.path, 8192)
                .map(|bytes| extract_frontmatter_summary(&String::from_utf8_lossy(&bytes)))
                .unwrap_or_default()
        } else {
            FrontmatterSummary::default()
        };
        if let Some(entry) = LinkTargetEntry::build(
            file.id.clone(),
            file.path.clone(),
            file.kind,
            &manifest.groups,
            &fm,
        ) {
            entries.push(entry);
        }
    }
    LinkTargetIndex::new(entries)
}

/// 为逻辑章节（同路径下的大纲与正文）建立等价组，用于识别 `[[雨夜]]` 同时指向该章的大纲与正文。
fn build_logical_peer_groups(
    manifest: &Manifest,
    active_files: &[IndexedFile],
) -> HashMap<String, HashSet<String>> {
    let mut chapter_groups: HashMap<String, HashSet<String>> = HashMap::new();
    for file in active_files {
        if let Some((parent_rel, stem, false)) =
            parse_outline_or_manuscript_target(manifest, &file.path)
            && !stem.is_empty()
        {
            let key = comparison_key(&join_rel(&parent_rel, &stem));
            chapter_groups
                .entry(key)
                .or_default()
                .insert(file.id.clone());
        }
    }
    let mut by_file_id: HashMap<String, HashSet<String>> = HashMap::new();
    for ids in chapter_groups.into_values() {
        for id in &ids {
            by_file_id.insert(id.clone(), ids.clone());
        }
    }
    for file in active_files {
        by_file_id
            .entry(file.id.clone())
            .or_insert_with(|| HashSet::from([file.id.clone()]));
    }
    by_file_id
}

fn collect_impact_target_ids(
    manifest: &Manifest,
    active_files: &[IndexedFile],
    target_path: &WorkPath,
) -> HashSet<String> {
    let paths = collect_delete_file_paths(manifest, active_files, target_path);
    let path_keys: HashSet<String> = paths.iter().map(|p| comparison_key(p.as_str())).collect();
    active_files
        .iter()
        .filter(|f| path_keys.contains(&comparison_key(f.path.as_str())))
        .map(|f| f.id.clone())
        .collect()
}

fn append_link_rewrite_steps(
    steps: &mut Vec<PlannedStep>,
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    active_files: &[IndexedFile],
    renamed_targets: &[RenamedFileTarget],
) -> Result<()> {
    if renamed_targets.is_empty() {
        return Ok(());
    }

    let pre_index = build_link_index_from_files(work_root, manifest, active_files);
    let peer_groups = build_logical_peer_groups(manifest, active_files);

    let mut renamed_by_id: HashMap<&str, &RenamedFileTarget> = HashMap::new();
    let mut renamed_ids: HashSet<String> = HashSet::new();
    for t in renamed_targets {
        renamed_by_id.insert(t.file_id.as_str(), t);
        renamed_ids.insert(t.file_id.clone());
    }

    let mut post_entries = Vec::with_capacity(active_files.len());
    for file in active_files {
        let mut fm = if ends_with_ascii_ci(file.path.as_str(), ".md") {
            work_root
                .read_head(&file.path, 8192)
                .map(|bytes| extract_frontmatter_summary(&String::from_utf8_lossy(&bytes)))
                .unwrap_or_default()
        } else {
            FrontmatterSummary::default()
        };
        let (effective_path, effective_kind) = if let Some(rt) = renamed_by_id.get(file.id.as_str())
        {
            if let Some(title) = &rt.title_override
                && (fm.title.is_some() || to_file_stem(title) != title.as_str())
            {
                fm.title = Some(title.clone());
            }
            (rt.new_path.clone(), rt.new_kind)
        } else {
            (file.path.clone(), file.kind)
        };
        if let Some(entry) = LinkTargetEntry::build(
            file.id.clone(),
            effective_path,
            effective_kind,
            &manifest.groups,
            &fm,
        ) {
            post_entries.push(entry);
        }
    }
    let post_index = LinkTargetIndex::new(post_entries);

    for file in active_files {
        if !ends_with_ascii_ci(file.path.as_str(), ".md") {
            continue;
        }
        let write_path = renamed_by_id
            .get(file.id.as_str())
            .map(|rt| rt.new_path.clone())
            .unwrap_or_else(|| file.path.clone());

        let existing_step_idx = steps.iter().position(|step| match step {
            PlannedStep::WriteFile { path, .. } => *path == write_path,
            _ => false,
        });

        let (orig_disk_bytes, working_bytes) = if let Some(idx) = existing_step_idx {
            match &steps[idx] {
                PlannedStep::WriteFile {
                    prev_bytes,
                    next_bytes,
                    ..
                } => (
                    prev_bytes.clone().unwrap_or_else(|| next_bytes.clone()),
                    next_bytes.clone(),
                ),
                _ => continue,
            }
        } else {
            let Ok(bytes) = work_root.read(&file.path) else {
                continue;
            };
            (bytes.clone(), bytes)
        };

        let Ok(text) = std::str::from_utf8(&working_bytes) else {
            continue;
        };
        let spans = parse_links(text);
        if spans.is_empty() {
            continue;
        }

        let mut rewrites = Vec::new();
        for span in spans {
            let detail = pre_index.resolve_with_detail(&span.target);
            let matched_id = match &detail.resolution {
                Resolution::Resolved(id) if renamed_ids.contains(id) => Some(id.clone()),
                Resolution::Ambiguous(ids) if !ids.is_empty() => {
                    let first = &ids[0];
                    let same_peer = peer_groups
                        .get(first)
                        .is_some_and(|peers| ids.iter().all(|id| peers.contains(id)));
                    if same_peer && ids.iter().all(|id| renamed_ids.contains(id)) {
                        Some(first.clone())
                    } else {
                        None
                    }
                }
                _ => None,
            };
            let Some(target_id) = matched_id else {
                continue;
            };

            let peers = peer_groups
                .get(&target_id)
                .cloned()
                .unwrap_or_else(|| HashSet::from([target_id.clone()]));

            // 若原链接通过别名（aliases）命中且改名后仍通过同一别名唯一命中该文件，保持原链接文本不变。
            if detail.match_kind == Some(LinkMatchKind::Alias) {
                let still_resolves = match post_index.resolve(&span.target) {
                    Resolution::Resolved(id) => id == target_id,
                    Resolution::Ambiguous(ids) => {
                        !ids.is_empty() && ids.iter().all(|id| peers.contains(id))
                    }
                    Resolution::Unresolved => false,
                };
                if still_resolves {
                    continue;
                }
            }

            let was_path_link = span.target.contains('/') || span.target.contains('\\');
            let had_group_prefix = pre_index
                .get(&target_id)
                .is_some_and(|e| e.target_has_group_prefix(&span.target));
            let Some(new_target_text) = post_index.choose_rewritten_target(
                &target_id,
                was_path_link,
                had_group_prefix,
                &peers,
            ) else {
                continue;
            };

            let replacement = format_wikilink(
                &new_target_text,
                span.anchor.as_deref(),
                span.alias.as_deref(),
            );
            if replacement != text[span.byte_start..span.byte_end] {
                rewrites.push((span.byte_start, span.byte_end, replacement));
            }
        }

        if rewrites.is_empty() {
            continue;
        }

        let updated_text = apply_rewrites(text, &rewrites);
        record_snapshot(
            db,
            &file.id,
            &orig_disk_bytes,
            "restore",
            Some("改名更新链接前"),
        )?;

        if let Some(idx) = existing_step_idx {
            if let PlannedStep::WriteFile { next_bytes, .. } = &mut steps[idx] {
                *next_bytes = updated_text.into_bytes();
            }
        } else {
            steps.push(PlannedStep::WriteFile {
                path: write_path,
                prev_bytes: Some(orig_disk_bytes),
                next_bytes: updated_text.into_bytes(),
            });
        }
    }

    Ok(())
}

/// 在所有受管 Markdown 文件中找出指向目标节点/文件的 `[[链接]]`（基于 Markdown AST 与链接解析索引，跳过代码块）。
pub fn find_affected_link_files(
    work_root: &WorkRoot,
    active_files: &[IndexedFile],
    manifest: &Manifest,
    target_path: &WorkPath,
) -> Vec<AffectedLinkFile> {
    let target_ids = collect_impact_target_ids(manifest, active_files, target_path);
    if target_ids.is_empty() {
        return Vec::new();
    }

    let index = build_link_index_from_files(work_root, manifest, active_files);
    let peer_groups = build_logical_peer_groups(manifest, active_files);

    let mut out = Vec::new();
    for file in active_files {
        if !ends_with_ascii_ci(file.path.as_str(), ".md") {
            continue;
        }
        let Ok(bytes) = work_root.read(&file.path) else {
            continue;
        };
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        let spans = parse_links(text);
        let mut match_count = 0usize;
        for span in spans {
            let matches = match index.resolve(&span.target) {
                Resolution::Resolved(id) => target_ids.contains(&id),
                Resolution::Ambiguous(ids) if !ids.is_empty() => {
                    let first = &ids[0];
                    let same_peer = peer_groups
                        .get(first)
                        .is_some_and(|peers| ids.iter().all(|id| peers.contains(id)));
                    same_peer && ids.iter().all(|id| target_ids.contains(id))
                }
                _ => false,
            };
            if matches {
                match_count += 1;
            }
        }
        if match_count > 0 {
            out.push(AffectedLinkFile {
                path: file.path.as_str().to_owned(),
                match_count,
            });
        }
    }
    out
}

fn build_initial_outline_md(
    display_name: &str,
    include_title_fm: bool,
    is_container: bool,
) -> String {
    let fm = if include_title_fm {
        let escaped = escape_yaml_quoted(display_name);
        format!("---\ntitle: \"{escaped}\"\nstatus: draft\n---\n")
    } else {
        "---\nstatus: draft\n---\n".to_owned()
    };
    if is_container {
        format!("{fm}\n# {display_name}\n\n<!-- zembla:toc -->\n<!-- /zembla:toc -->\n")
    } else {
        format!("{fm}\n# {display_name}\n\n")
    }
}

fn escape_yaml_quoted(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn number_width_for_count(count: usize) -> usize {
    if count <= 99 {
        2
    } else if count <= 999 {
        3
    } else {
        4
    }
}

fn join_rel(parent_rel: &str, name: &str) -> String {
    if parent_rel.is_empty() {
        name.to_owned()
    } else {
        format!("{parent_rel}/{name}")
    }
}

fn strip_group_prefix<'a>(path: &'a str, group: &str) -> Option<&'a str> {
    let group_segs: Vec<String> = group
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .map(comparison_key)
        .collect();
    if group_segs.is_empty() {
        return None;
    }
    let mut byte_offset = 0usize;
    for (idx, expected) in group_segs.iter().enumerate() {
        let rest = &path[byte_offset..];
        let seg_end = rest.find('/')?;
        let seg = &rest[..seg_end];
        if comparison_key(seg) != *expected {
            return None;
        }
        byte_offset += seg_end + 1;
        if idx + 1 == group_segs.len() {
            return Some(&path[byte_offset..]);
        }
    }
    None
}

fn strip_ci_prefix<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    let mut v_idx = 0usize;
    let mut p_segs = prefix.split('/').filter(|s| !s.is_empty()).peekable();
    while let Some(p_seg) = p_segs.next() {
        let rest = &value[v_idx..];
        let slash = rest.find('/')?;
        let v_seg = &rest[..slash];
        if comparison_key(v_seg) != comparison_key(p_seg) {
            return None;
        }
        v_idx += slash + 1;
        if p_segs.peek().is_none() {
            return Some(&value[v_idx..]);
        }
    }
    Some(&value[v_idx..])
}

fn ends_with_ascii_ci(value: &str, suffix: &str) -> bool {
    let v_len = value.len();
    let s_len = suffix.len();
    v_len > s_len
        && value.is_char_boundary(v_len - s_len)
        && value[v_len - s_len..].eq_ignore_ascii_case(suffix)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        index::get_file_by_path, recent::SettingsStore, work::create_work, work_access::open_work,
        work_manager::WorkManager,
    };
    use std::{collections::HashMap, fs, path::Path};
    use tempfile::tempdir;
    use zembla_core::work::LevelDef;

    fn copy_dir_recursive(src: &Path, dst: &Path) {
        fs::create_dir_all(dst).unwrap();
        for entry in fs::read_dir(src).unwrap() {
            let entry = entry.unwrap();
            if entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(".zembla")
            {
                continue;
            }
            let src_path = entry.path();
            let dst_path = dst.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                copy_dir_recursive(&src_path, &dst_path);
            } else {
                fs::copy(&src_path, &dst_path).unwrap();
            }
        }
    }

    fn snapshot_all_bytes(dir: &Path, prefix: &str, out: &mut HashMap<String, Vec<u8>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.eq_ignore_ascii_case(".zembla") {
                continue;
            }
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() {
                snapshot_all_bytes(&path, &rel, out);
            } else {
                out.insert(rel, fs::read(&path).unwrap());
            }
        }
    }

    #[test]
    fn create_rename_reorder_and_preview_links_keep_outline_and_manuscript_in_sync() {
        let tmp = tempdir().unwrap();
        let sample_src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/示例作品");
        let work_dir = tmp.path().join("中文作品_T24");
        copy_dir_recursive(&sample_src, &work_dir);

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        let session = manager.active().unwrap();
        let root = WorkRoot::new(&work_dir).unwrap();
        let db = session.db();
        let manifest = session.manifest();

        let act1_outline = WorkPath::new("大纲/01-初入雨城/01-抵达之前/_大纲.md").unwrap();
        let created = create_node(
            &root,
            db,
            manifest,
            Some(&act1_outline),
            "outline",
            "新章节？",
        )
        .unwrap();
        assert_eq!(
            created.target_path.as_str(),
            "大纲/01-初入雨城/01-抵达之前/04-新章节？.md"
        );
        assert!(
            !root
                .exists_exact_case(
                    &WorkPath::new("正文/01-初入雨城/01-抵达之前/04-新章节？.md").unwrap()
                )
                .unwrap()
        );

        let yuye_outline = WorkPath::new("大纲/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap();
        let yuye_ms = WorkPath::new("正文/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap();
        let old_id = get_file_by_path(db, &yuye_outline).unwrap().unwrap().id;

        let impact = preview_impact(&root, db, manifest, &yuye_outline).unwrap();
        assert_eq!(impact.delete_targets.len(), 2);

        let renamed = rename_node(&root, db, manifest, &yuye_outline, "暴雨夜").unwrap();
        let new_outline = WorkPath::new("大纲/01-初入雨城/01-抵达之前/03-暴雨夜.md").unwrap();
        let new_ms = WorkPath::new("正文/01-初入雨城/01-抵达之前/03-暴雨夜.md").unwrap();
        assert_eq!(renamed.target_path, new_outline);
        assert!(!root.exists_exact_case(&yuye_outline).unwrap());
        assert!(!root.exists_exact_case(&yuye_ms).unwrap());
        assert!(root.exists_exact_case(&new_outline).unwrap());
        assert!(root.exists_exact_case(&new_ms).unwrap());
        assert_eq!(
            get_file_by_path(db, &new_outline).unwrap().unwrap().id,
            old_id
        );

        reorder_outline_nodes(
            &root,
            db,
            manifest,
            Some(&act1_outline),
            &[
                created.target_path.clone(),
                WorkPath::new("大纲/01-初入雨城/01-抵达之前/01-抵达.md").unwrap(),
                WorkPath::new("大纲/01-初入雨城/01-抵达之前/02-旧书店.md").unwrap(),
                new_outline.clone(),
            ],
        )
        .unwrap();
        assert!(
            root.exists_exact_case(
                &WorkPath::new("大纲/01-初入雨城/01-抵达之前/01-新章节？.md").unwrap()
            )
            .unwrap()
        );
        assert!(
            root.exists_exact_case(
                &WorkPath::new("正文/01-初入雨城/01-抵达之前/02-抵达.md").unwrap()
            )
            .unwrap()
        );
        assert!(
            root.exists_exact_case(
                &WorkPath::new("正文/01-初入雨城/01-抵达之前/04-暴雨夜.md").unwrap()
            )
            .unwrap()
        );
    }

    #[test]
    fn case_only_rename_succeeds_for_chapter_outline_and_manuscript() {
        let tmp = tempdir().unwrap();
        let levels = vec![LevelDef {
            key: "chapter".into(),
            name: "章".into(),
            numbering: "global".into(),
            style: "chinese".into(),
            extra: Default::default(),
        }];
        let work_dir = create_work(tmp.path(), "大小写改名", levels).unwrap();
        let root = WorkRoot::new(&work_dir).unwrap();
        let out_src = WorkPath::new("大纲/01-draft.md").unwrap();
        let ms_src = WorkPath::new("正文/01-draft.md").unwrap();
        root.write(&out_src, b"# draft\n").unwrap();
        root.write(&ms_src, b"# draft body\n").unwrap();

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        let session = manager.active().unwrap();

        rename_node(&root, session.db(), session.manifest(), &out_src, "Draft").unwrap();

        let out_dst = WorkPath::new("大纲/01-Draft.md").unwrap();
        let ms_dst = WorkPath::new("正文/01-Draft.md").unwrap();
        assert!(!root.exists_exact_case(&out_src).unwrap());
        assert!(!root.exists_exact_case(&ms_src).unwrap());
        assert!(root.exists_exact_case(&out_dst).unwrap());
        assert!(root.exists_exact_case(&ms_dst).unwrap());
    }

    #[test]
    fn failure_injected_mid_rename_leaves_disk_and_db_consistent() {
        let tmp = tempdir().unwrap();
        let levels = vec![LevelDef {
            key: "chapter".into(),
            name: "章".into(),
            numbering: "global".into(),
            style: "chinese".into(),
            extra: Default::default(),
        }];
        let work_dir = create_work(tmp.path(), "失败回滚作品", levels).unwrap();
        let root = WorkRoot::new(&work_dir).unwrap();
        let out_src = WorkPath::new("大纲/01-雾夜.md").unwrap();
        let ms_src = WorkPath::new("正文/01-雾夜.md").unwrap();
        root.write(&out_src, b"# outline\n").unwrap();
        root.write(&ms_src, b"# body\n").unwrap();

        // 在正文侧预先放入同名目标文件，模拟第二步改名因目标不可写/冲突而失败。
        let ms_conflict = WorkPath::new("正文/01-晴昼.md").unwrap();
        root.write(&ms_conflict, b"occupied\n").unwrap();

        let mut before_bytes = HashMap::new();
        snapshot_all_bytes(&work_dir, "", &mut before_bytes);

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        let session = manager.active().unwrap();
        let out_id = get_file_by_path(session.db(), &out_src)
            .unwrap()
            .unwrap()
            .id;

        let err =
            rename_node(&root, session.db(), session.manifest(), &out_src, "晴昼").unwrap_err();
        assert!(matches!(err, Error::AlreadyExists));

        let mut after_bytes = HashMap::new();
        snapshot_all_bytes(&work_dir, "", &mut after_bytes);
        assert_eq!(after_bytes, before_bytes);
        assert_eq!(
            get_file_by_path(session.db(), &out_src)
                .unwrap()
                .unwrap()
                .id,
            out_id
        );
    }

    #[test]
    fn lists_affected_link_files_for_entry_rename_or_delete() {
        let tmp = tempdir().unwrap();
        let sample_src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/示例作品");
        let work_dir = tmp.path().join("链接查找测试");
        copy_dir_recursive(&sample_src, &work_dir);

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        let session = manager.active().unwrap();
        let root = WorkRoot::new(&work_dir).unwrap();

        let entry_path = WorkPath::new("设定/人物/林晚.md").unwrap();
        let preview = preview_impact(&root, session.db(), session.manifest(), &entry_path).unwrap();
        assert!(
            !preview.affected_links.is_empty(),
            "示例作品中应有多处 [[林晚]] 链接被列出"
        );
        assert!(
            preview
                .affected_links
                .iter()
                .any(|f| f.path == "大纲/_大纲.md")
        );
    }
}
