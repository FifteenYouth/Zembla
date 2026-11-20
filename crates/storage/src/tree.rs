//! 作品文件树构建：合并「大纲」与「正文」树，并按分组整理其余资源（T2.3）。

use crate::{
    Result,
    db::WorkDb,
    index::{IndexedFile, list_active_files},
    work_fs::WorkRoot,
};
use serde::{Deserialize, Serialize};
use std::{cmp::Ordering, collections::BTreeMap};
use zembla_core::{
    naming::comparison_key,
    path::WorkPath,
    tree::{
        FrontmatterSummary, NodeStatus, compare_node_stems, extract_frontmatter_summary,
        format_node_display_label, split_stem_number,
    },
    work::{FileKind, LevelDef, Manifest},
};

/// 只读取文件头部 4 KiB 以快速提取 frontmatter，避免在构建树时读入整章正文。
const FRONTMATTER_HEAD_BYTES: usize = 4096;

/// 合并后的大纲树节点类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutlineNodeKind {
    Root,
    Container,
    Chapter,
}

/// 合并显示的大纲与正文树节点。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutlineTreeNode {
    pub id: String,
    pub label: String,
    pub title: String,
    pub kind: OutlineNodeKind,
    pub depth: usize,
    pub outline_path: Option<String>,
    pub manuscript_path: Option<String>,
    pub status: Option<NodeStatus>,
    pub chapter_count: usize,
    pub children: Vec<OutlineTreeNode>,
}

/// 资源分组中的节点（目录或文件）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceTreeNode {
    pub id: String,
    pub label: String,
    pub path: Option<String>,
    pub is_dir: bool,
    pub file_count: usize,
    pub status: Option<NodeStatus>,
    pub children: Vec<ResourceTreeNode>,
}

/// 侧栏资源分组（设定 / 资料 / 指南 / 工作台 / 其他）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceGroup {
    pub id: String,
    pub label: String,
    pub file_count: usize,
    pub items: Vec<ResourceTreeNode>,
}

/// 完整作品文件树数据。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkTree {
    pub work_title: String,
    pub levels: Vec<LevelDef>,
    pub outline_root: OutlineTreeNode,
    pub groups: Vec<ResourceGroup>,
}

#[derive(Default)]
struct DraftOutlineNode {
    raw_stem: String,
    is_dir: bool,
    outline_file: Option<IndexedFile>,
    manuscript_file: Option<IndexedFile>,
    children: BTreeMap<String, DraftOutlineNode>,
}

#[derive(Default)]
struct DraftResourceNode {
    raw_name: String,
    is_dir: bool,
    file: Option<IndexedFile>,
    display_override: Option<String>,
    children: BTreeMap<String, DraftResourceNode>,
}

/// 从已打开作品的 files 索引与磁盘 frontmatter 头部构建侧栏文件树。
pub fn build_work_tree(work_root: &WorkRoot, db: &WorkDb, manifest: &Manifest) -> Result<WorkTree> {
    let active_files = list_active_files(db)?;
    let outline_root = build_outline_tree(work_root, manifest, &active_files);

    let mut entry_files = Vec::new();
    let mut material_files = Vec::new();
    let mut guide_files = Vec::new();
    let mut board_files = Vec::new();
    let mut other_files = Vec::new();

    for file in active_files {
        match file.kind {
            FileKind::Outline | FileKind::Manuscript => {}
            FileKind::Entry => entry_files.push(file),
            FileKind::Material => material_files.push(file),
            FileKind::Guide => guide_files.push(file),
            FileKind::Board => board_files.push(file),
            FileKind::Other => {
                if !file.path.as_str().eq_ignore_ascii_case("zembla.json") {
                    other_files.push(file);
                }
            }
        }
    }

    let mut groups = vec![
        build_folder_group(
            work_root,
            "entries",
            "设定",
            &manifest.groups.entries,
            entry_files,
            false,
        ),
        build_folder_group(
            work_root,
            "materials",
            "资料",
            &manifest.groups.materials,
            material_files,
            false,
        ),
        build_guides_group(work_root, &manifest.groups.guides, guide_files),
        build_folder_group(
            work_root,
            "workbench",
            "工作台",
            &manifest.groups.workbench,
            board_files,
            true,
        ),
    ];

    if !other_files.is_empty() {
        groups.push(build_other_group(work_root, other_files));
    }

    Ok(WorkTree {
        work_title: manifest.title.clone(),
        levels: manifest.levels.clone(),
        outline_root,
        groups,
    })
}

fn build_outline_tree(
    work_root: &WorkRoot,
    manifest: &Manifest,
    files: &[IndexedFile],
) -> OutlineTreeNode {
    let mut root_draft = DraftOutlineNode {
        raw_stem: "全书".into(),
        is_dir: true,
        ..DraftOutlineNode::default()
    };

    for file in files {
        match file.kind {
            FileKind::Outline => {
                if let Some(rel) = strip_group_prefix(file.path.as_str(), &manifest.groups.outline)
                {
                    insert_outline_file(&mut root_draft, rel, file.clone(), true);
                }
            }
            FileKind::Manuscript => {
                if let Some(rel) =
                    strip_group_prefix(file.path.as_str(), &manifest.groups.manuscript)
                {
                    insert_outline_file(&mut root_draft, rel, file.clone(), false);
                }
            }
            _ => {}
        }
    }

    let root_summary = root_draft
        .outline_file
        .as_ref()
        .map(|f| read_summary_best_effort(work_root, &f.path))
        .unwrap_or_default();

    let mut global_counters = vec![0usize; manifest.levels.len().max(1)];
    let mut children = materialize_outline_children(
        work_root,
        &root_draft.children,
        &manifest.levels,
        1,
        &mut global_counters,
    );
    children.shrink_to_fit();
    let chapter_count = count_chapters(&children);

    let root_id = root_draft
        .outline_file
        .as_ref()
        .map(|f| f.id.clone())
        .unwrap_or_else(|| "outline-root".to_owned());

    OutlineTreeNode {
        id: root_id,
        label: "全书".to_owned(),
        title: root_summary.title.unwrap_or_else(|| "全书".to_owned()),
        kind: OutlineNodeKind::Root,
        depth: 0,
        outline_path: root_draft.outline_file.map(|f| f.path.as_str().to_owned()),
        manuscript_path: None,
        status: root_summary.status,
        chapter_count,
        children,
    }
}

fn insert_outline_file(
    root: &mut DraftOutlineNode,
    rel: &str,
    file: IndexedFile,
    is_outline: bool,
) {
    let segments: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return;
    }

    // 根目录下的 _大纲.md 挂在全书根节点。
    if is_outline && segments.len() == 1 && is_outline_index_file(segments[0]) {
        root.outline_file = Some(file);
        return;
    }

    let mut cur = root;
    for (idx, seg) in segments.iter().enumerate() {
        let is_last = idx + 1 == segments.len();
        if is_last {
            if is_outline && is_outline_index_file(seg) {
                cur.outline_file = Some(file);
                return;
            }
            let stem = strip_md_ext(seg);
            let key = format!("file:{}", comparison_key(stem));
            let node = cur.children.entry(key).or_insert_with(|| DraftOutlineNode {
                raw_stem: stem.to_owned(),
                is_dir: false,
                ..DraftOutlineNode::default()
            });
            if node.raw_stem.is_empty() {
                node.raw_stem = stem.to_owned();
            }
            if is_outline {
                node.outline_file = Some(file);
            } else {
                node.manuscript_file = Some(file);
            }
            return;
        }

        let key = format!("dir:{}", comparison_key(seg));
        cur = cur.children.entry(key).or_insert_with(|| DraftOutlineNode {
            raw_stem: (*seg).to_owned(),
            is_dir: true,
            ..DraftOutlineNode::default()
        });
    }
}

fn materialize_outline_children(
    work_root: &WorkRoot,
    map: &BTreeMap<String, DraftOutlineNode>,
    levels: &[LevelDef],
    depth: usize,
    global_counters: &mut [usize],
) -> Vec<OutlineTreeNode> {
    let mut items: Vec<&DraftOutlineNode> = map.values().collect();
    items.sort_by(|a, b| {
        compare_node_stems(&a.raw_stem, &b.raw_stem).then_with(|| b.is_dir.cmp(&a.is_dir))
    });

    let level_idx = depth.saturating_sub(1).min(levels.len().saturating_sub(1));
    let level_def = levels.get(level_idx);

    let mut out = Vec::with_capacity(items.len());
    for (idx_in_parent, item) in items.into_iter().enumerate() {
        let is_chapter = !item.is_dir && item.children.is_empty();
        let kind = if is_chapter {
            OutlineNodeKind::Chapter
        } else {
            OutlineNodeKind::Container
        };

        let outline_summary = item
            .outline_file
            .as_ref()
            .map(|f| read_summary_best_effort(work_root, &f.path))
            .unwrap_or_default();
        let manuscript_summary = item
            .manuscript_file
            .as_ref()
            .map(|f| read_summary_best_effort(work_root, &f.path))
            .unwrap_or_default();

        let (_, stem_name) = split_stem_number(&item.raw_stem);
        let title = outline_summary
            .title
            .or(manuscript_summary.title)
            .unwrap_or_else(|| stem_name.to_owned());

        let local_index = idx_in_parent + 1;
        let label = if let Some(level) = level_def {
            let index = if level.numbering == "global" {
                global_counters[level_idx] += 1;
                global_counters[level_idx]
            } else {
                local_index
            };
            format_node_display_label(level, index, &title)
        } else {
            title.clone()
        };

        let status = if is_chapter {
            manuscript_summary.status.or(outline_summary.status)
        } else {
            outline_summary.status
        };

        let children = if item.children.is_empty() {
            Vec::new()
        } else {
            materialize_outline_children(
                work_root,
                &item.children,
                levels,
                depth + 1,
                global_counters,
            )
        };

        let chapter_count = if is_chapter {
            1
        } else {
            count_chapters(&children)
        };

        let id = item
            .manuscript_file
            .as_ref()
            .or(item.outline_file.as_ref())
            .map(|f| f.id.clone())
            .unwrap_or_else(|| format!("outline-dir:{depth}:{}", item.raw_stem));

        out.push(OutlineTreeNode {
            id,
            label,
            title,
            kind,
            depth,
            outline_path: item
                .outline_file
                .as_ref()
                .map(|f| f.path.as_str().to_owned()),
            manuscript_path: item
                .manuscript_file
                .as_ref()
                .map(|f| f.path.as_str().to_owned()),
            status,
            chapter_count,
            children,
        });
    }

    out
}

fn count_chapters(nodes: &[OutlineTreeNode]) -> usize {
    nodes
        .iter()
        .map(|n| {
            if n.kind == OutlineNodeKind::Chapter {
                1
            } else {
                n.chapter_count
            }
        })
        .sum()
}

fn build_folder_group(
    work_root: &WorkRoot,
    id: &str,
    label: &str,
    group_prefix: &str,
    files: Vec<IndexedFile>,
    strip_board_suffix: bool,
) -> ResourceGroup {
    let file_count = files.len();
    let mut root = DraftResourceNode::default();
    for file in files {
        let rel = strip_group_prefix(file.path.as_str(), group_prefix)
            .unwrap_or_else(|| file.path.as_str())
            .to_owned();
        insert_resource_file(&mut root, &rel, file, strip_board_suffix);
    }
    let items = materialize_resource_children(work_root, &root.children, id);
    ResourceGroup {
        id: id.to_owned(),
        label: label.to_owned(),
        file_count,
        items,
    }
}

fn build_guides_group(
    work_root: &WorkRoot,
    group_prefix: &str,
    files: Vec<IndexedFile>,
) -> ResourceGroup {
    let file_count = files.len();
    let mut root = DraftResourceNode::default();
    for file in files {
        let rel = strip_group_prefix(file.path.as_str(), group_prefix)
            .unwrap_or_else(|| file.path.as_str())
            .to_owned();
        let segments: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
        // 规范的指南为 <指南名>/SKILL.md，在侧栏直接显示为指南条目。
        if segments.len() == 2 && segments[1].eq_ignore_ascii_case("SKILL.md") {
            let guide_name = segments[0].to_owned();
            let key = format!("file:{}", comparison_key(&guide_name));
            root.children.insert(
                key,
                DraftResourceNode {
                    raw_name: guide_name.clone(),
                    is_dir: false,
                    file: Some(file),
                    display_override: Some(guide_name),
                    children: BTreeMap::new(),
                },
            );
        } else {
            insert_resource_file(&mut root, &rel, file, false);
        }
    }
    let items = materialize_resource_children(work_root, &root.children, "guides");
    ResourceGroup {
        id: "guides".to_owned(),
        label: "指南".to_owned(),
        file_count,
        items,
    }
}

fn build_other_group(work_root: &WorkRoot, files: Vec<IndexedFile>) -> ResourceGroup {
    let file_count = files.len();
    let mut root = DraftResourceNode::default();
    for file in files {
        let rel = file.path.as_str().to_owned();
        insert_resource_file(&mut root, &rel, file, false);
    }
    let items = materialize_resource_children(work_root, &root.children, "other");
    ResourceGroup {
        id: "other".to_owned(),
        label: "其他".to_owned(),
        file_count,
        items,
    }
}

fn insert_resource_file(
    root: &mut DraftResourceNode,
    rel: &str,
    file: IndexedFile,
    strip_board_suffix: bool,
) {
    let segments: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return;
    }
    let mut cur = root;
    for (idx, seg) in segments.iter().enumerate() {
        let is_last = idx + 1 == segments.len();
        if is_last {
            let display_name = if strip_board_suffix {
                strip_board_ext(seg)
            } else {
                strip_md_ext(seg)
            };
            let key = format!("file:{}:{idx}:{}", comparison_key(seg), file.id);
            cur.children.insert(
                key,
                DraftResourceNode {
                    raw_name: display_name.to_owned(),
                    is_dir: false,
                    file: Some(file),
                    display_override: None,
                    children: BTreeMap::new(),
                },
            );
            return;
        }
        let key = format!("dir:{}", comparison_key(seg));
        cur = cur
            .children
            .entry(key)
            .or_insert_with(|| DraftResourceNode {
                raw_name: (*seg).to_owned(),
                is_dir: true,
                file: None,
                display_override: None,
                children: BTreeMap::new(),
            });
    }
}

fn materialize_resource_children(
    work_root: &WorkRoot,
    map: &BTreeMap<String, DraftResourceNode>,
    prefix: &str,
) -> Vec<ResourceTreeNode> {
    let mut nodes: Vec<&DraftResourceNode> = map.values().collect();
    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => compare_node_stems(&a.raw_name, &b.raw_name),
    });

    let mut out = Vec::with_capacity(nodes.len());
    for item in nodes {
        if item.is_dir {
            let dir_key = format!("{prefix}/{}", item.raw_name);
            let children = materialize_resource_children(work_root, &item.children, &dir_key);
            let file_count: usize = children
                .iter()
                .map(|c| if c.is_dir { c.file_count } else { 1 })
                .sum();
            let (_, label_name) = split_stem_number(&item.raw_name);
            out.push(ResourceTreeNode {
                id: format!("dir:{dir_key}"),
                label: label_name.to_owned(),
                path: None,
                is_dir: true,
                file_count,
                status: None,
                children,
            });
        } else if let Some(file) = &item.file {
            let is_md = ends_with_ascii_ci(file.path.as_str(), ".md");
            let summary = if is_md {
                read_summary_best_effort(work_root, &file.path)
            } else {
                FrontmatterSummary::default()
            };
            let (_, clean_stem) = split_stem_number(&item.raw_name);
            let label = item
                .display_override
                .clone()
                .or(summary.title)
                .unwrap_or_else(|| clean_stem.to_owned());
            out.push(ResourceTreeNode {
                id: file.id.clone(),
                label,
                path: Some(file.path.as_str().to_owned()),
                is_dir: false,
                file_count: 0,
                status: summary.status,
                children: Vec::new(),
            });
        }
    }
    out
}

fn read_summary_best_effort(work_root: &WorkRoot, path: &WorkPath) -> FrontmatterSummary {
    let Ok(bytes) = work_root.read_head(path, FRONTMATTER_HEAD_BYTES) else {
        return FrontmatterSummary::default();
    };
    let head = String::from_utf8_lossy(&bytes);
    extract_frontmatter_summary(&head)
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

fn is_outline_index_file(name: &str) -> bool {
    name.eq_ignore_ascii_case("_大纲.md")
}

fn strip_md_ext(name: &str) -> &str {
    if ends_with_ascii_ci(name, ".md") {
        &name[..name.len() - 3]
    } else {
        name
    }
}

fn strip_board_ext(name: &str) -> &str {
    if ends_with_ascii_ci(name, ".board.json") {
        &name[..name.len() - ".board.json".len()]
    } else {
        name
    }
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
        recent::SettingsStore, work::create_work, work_access::open_work, work_manager::WorkManager,
    };
    use std::{fs, path::Path, time::Instant};
    use tempfile::tempdir;

    fn copy_dir_recursive(src: &Path, dst: &Path) {
        fs::create_dir_all(dst).unwrap();
        for entry in fs::read_dir(src).unwrap() {
            let entry = entry.unwrap();
            let src_path = entry.path();
            let dst_path = dst.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                copy_dir_recursive(&src_path, &dst_path);
            } else {
                fs::copy(&src_path, &dst_path).unwrap();
            }
        }
    }

    #[test]
    fn builds_merged_tree_and_groups_for_sample_work() {
        let tmp = tempdir().unwrap();
        let sample_src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/示例作品");
        let work_dir = tmp.path().join("示例拷贝");
        copy_dir_recursive(&sample_src, &work_dir);

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        let session = manager.active().unwrap();
        let root = WorkRoot::new(&work_dir).unwrap();

        let tree = build_work_tree(&root, session.db(), session.manifest()).unwrap();
        assert_eq!(tree.work_title, "雨城");
        assert_eq!(tree.outline_root.label, "全书");
        assert_eq!(tree.outline_root.chapter_count, 12);
        assert_eq!(tree.outline_root.children.len(), 2);

        let part1 = &tree.outline_root.children[0];
        assert_eq!(part1.label, "第一部 初入雨城");
        assert_eq!(part1.chapter_count, 6);
        let act1 = &part1.children[0];
        assert_eq!(act1.label, "第一幕 抵达之前");
        assert_eq!(act1.children[0].label, "第一章 抵达");
        assert_eq!(act1.children[0].status, Some(NodeStatus::Done));
        assert!(act1.children[0].outline_path.is_some());
        assert!(act1.children[0].manuscript_path.is_some());

        // 03-停电 只有大纲，尚未创建正文。
        let act2 = &part1.children[1];
        assert_eq!(act2.children[0].label, "第四章 信从何来？");
        assert_eq!(act2.children[2].label, "第六章 停电");
        assert!(act2.children[2].outline_path.is_some());
        assert!(act2.children[2].manuscript_path.is_none());

        // 分组：设定 / 资料 / 指南 / 工作台
        assert_eq!(tree.groups[0].id, "entries");
        assert_eq!(tree.groups[0].file_count, 8);
        assert_eq!(tree.groups[1].id, "materials");
        assert_eq!(tree.groups[1].file_count, 6);
        assert_eq!(tree.groups[2].id, "guides");
        assert_eq!(tree.groups[2].items[0].label, "克制的文风");
        assert_eq!(tree.groups[3].id, "workbench");
        assert_eq!(tree.groups[3].items[0].label, "人物关系");
    }

    #[test]
    fn builds_sixty_chapter_tree_well_under_budget() {
        let tmp = tempdir().unwrap();
        let levels = vec![
            LevelDef {
                key: "part".into(),
                name: "部".into(),
                numbering: "global".into(),
                style: "chinese".into(),
                extra: Default::default(),
            },
            LevelDef {
                key: "chapter".into(),
                name: "章".into(),
                numbering: "global".into(),
                style: "chinese".into(),
                extra: Default::default(),
            },
        ];
        let work_dir = create_work(tmp.path(), "六十章作品", levels).unwrap();
        let root = WorkRoot::new(&work_dir).unwrap();

        for part in 1..=2 {
            let part_name = format!("{part:02}-第{part}部分");
            root.create_dir(&WorkPath::new(format!("大纲/{part_name}")).unwrap())
                .unwrap();
            root.create_dir(&WorkPath::new(format!("正文/{part_name}")).unwrap())
                .unwrap();
            for ch in 1..=30 {
                let ch_name = format!("{ch:02}-章节{ch}.md");
                root.write(
                    &WorkPath::new(format!("大纲/{part_name}/{ch_name}")).unwrap(),
                    b"---
status: draft
---
# chapter
",
                )
                .unwrap();
                root.write(
                    &WorkPath::new(format!("正文/{part_name}/{ch_name}")).unwrap(),
                    b"---
status: revising
---
# chapter
",
                )
                .unwrap();
            }
        }

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        let session = manager.active().unwrap();

        let started = Instant::now();
        let tree = build_work_tree(&root, session.db(), session.manifest()).unwrap();
        let elapsed = started.elapsed();

        assert_eq!(tree.outline_root.chapter_count, 60);
        assert_eq!(
            tree.outline_root.children[1].children[29].label,
            "第六十章 章节30"
        );
        assert!(
            elapsed.as_millis() < 500,
            "60章文件树构建耗时过长：{elapsed:?}"
        );
    }
}
