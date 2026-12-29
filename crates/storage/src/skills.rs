//! 作品 Skill 树只读加载（经 `WorkRoot` 边界）。

use crate::{Error, Result, encoding::detect_text, file_io::normalize_to_lf, work_fs::WorkRoot};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, io::ErrorKind};
use zembla_core::{
    naming::comparison_key,
    path::WorkPath,
    skill::{
        BookLength, BookMeta, SkillBranch, SkillTrigger, default_branch_skill, default_root_skill,
        normalize_command_slug, parse_skill_document,
    },
    work::Manifest,
};

const SKILL_FILE_NAME: &str = "SKILL.md";

/// Skill 树中的单个节点（根节点、一级领域分支或二级以下自定义子节点）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillNode {
    pub id: String,
    pub parent_id: Option<String>,
    pub dir_path: String,
    pub file_path: String,
    pub depth: u32,
    pub branch: Option<SkillBranch>,
    pub is_root: bool,
    pub is_builtin_branch: bool,
    pub on_disk: bool,
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTrigger,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
    pub book_meta: Option<BookMeta>,
    pub children: Vec<SkillNode>,
}

/// 作品完整的 Skill 树。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillTree {
    pub work_id: String,
    pub guides_dir: String,
    pub root: SkillNode,
}

fn normalized_guides_dir(manifest: &Manifest) -> String {
    let norm: String = manifest
        .groups
        .guides
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    if norm.is_empty() {
        "指南".to_owned()
    } else {
        norm
    }
}

fn read_skill_file_if_exists(root: &WorkRoot, file_path: &WorkPath) -> Result<Option<String>> {
    match root.read(file_path) {
        Ok(bytes) => {
            let detected = detect_text(&bytes);
            let text = detected
                .text
                .unwrap_or_else(|| String::from_utf8_lossy(&bytes).into_owned());
            Ok(Some(normalize_to_lf(&text)))
        }
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

fn list_subdirs(root: &WorkRoot, dir_path: &WorkPath) -> Result<Vec<WorkPath>> {
    match root.list_directory_entries(dir_path, false) {
        Ok(entries) => {
            let dir_prefix = format!("{}/", comparison_key(dir_path.as_str()));
            let mut subdirs: Vec<WorkPath> = entries
                .into_iter()
                .filter(|entry| entry.is_dir)
                .filter(|entry| {
                    comparison_key(entry.path.as_str())
                        .strip_prefix(&dir_prefix)
                        .is_some_and(|rest| !rest.contains('/'))
                })
                .map(|entry| entry.path)
                .collect();
            subdirs.sort_by(|a, b| a.as_str().cmp(b.as_str()));
            Ok(subdirs)
        }
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        Err(err) => Err(err),
    }
}

fn build_disk_skill_node(
    raw_text: &str,
    dir_path: String,
    file_path: String,
    parent_id: Option<String>,
    depth: u32,
    branch: Option<SkillBranch>,
    is_builtin_branch: bool,
) -> SkillNode {
    let parsed = parse_skill_document(raw_text);
    let fallback_name = dir_path
        .rsplit('/')
        .next()
        .unwrap_or(dir_path.as_str())
        .to_owned();
    let name = parsed.name.unwrap_or(fallback_name);
    let command = parsed.command.unwrap_or_else(|| name.clone());
    SkillNode {
        id: dir_path.clone(),
        parent_id,
        dir_path,
        file_path,
        depth,
        branch,
        is_root: false,
        is_builtin_branch,
        on_disk: true,
        name,
        description: parsed.description.unwrap_or_default(),
        command,
        trigger: parsed.trigger,
        enabled: parsed.enabled,
        scope_paths: parsed.scope_paths,
        body: parsed.body,
        book_meta: None,
        children: Vec::new(),
    }
}

fn scan_child_skills(
    root: &WorkRoot,
    dir_wp: &WorkPath,
    parent_id: &str,
    depth: u32,
    branch: SkillBranch,
) -> Result<Vec<SkillNode>> {
    let subdirs = list_subdirs(root, dir_wp)?;
    let mut out = Vec::new();
    for subdir in subdirs {
        let skill_wp = WorkPath::new(format!("{}/{SKILL_FILE_NAME}", subdir.as_str()))?;
        if let Some(raw) = read_skill_file_if_exists(root, &skill_wp)? {
            let mut node = build_disk_skill_node(
                &raw,
                subdir.to_string(),
                skill_wp.to_string(),
                Some(parent_id.to_owned()),
                depth,
                Some(branch),
                false,
            );
            node.children = scan_child_skills(root, &subdir, &node.id, depth + 1, branch)?;
            out.push(node);
        } else {
            // 若中间目录没有 SKILL.md，把更深层的 SKILL.md 提升挂载到最近的有效父节点。
            let hoisted = scan_child_skills(root, &subdir, parent_id, depth, branch)?;
            out.extend(hoisted);
        }
    }
    Ok(out)
}

fn deduplicate_commands(node: &mut SkillNode, used: &mut HashSet<String>) {
    if node.is_root || node.is_builtin_branch {
        node.command.clear();
    } else {
        let base = normalize_command_slug(&node.command, &node.name);
        let mut candidate = base.clone();
        let mut suffix = 2u32;
        while !used.insert(comparison_key(&candidate)) {
            candidate = format!("{base}-{suffix}");
            suffix = suffix.saturating_add(1);
        }
        node.command = candidate;
    }

    for child in &mut node.children {
        deduplicate_commands(child, used);
    }
}

/// 严格只读地加载完整 Skill 树（不会修改磁盘上的任何文件）。
pub fn load_skill_tree(root: &WorkRoot, manifest: &Manifest) -> Result<SkillTree> {
    let guides_dir = normalized_guides_dir(manifest);
    let guides_wp = WorkPath::new(&guides_dir)?;
    let root_file_wp = WorkPath::new(format!("{guides_dir}/{SKILL_FILE_NAME}"))?;

    let root_raw = read_skill_file_if_exists(root, &root_file_wp)?;
    let default_root = default_root_skill(&manifest.title);
    let mut root_node = if let Some(raw) = root_raw {
        let parsed = parse_skill_document(&raw);
        let mut book_meta = parsed.book_meta;
        if book_meta.title.trim().is_empty() {
            book_meta.title = manifest.title.clone();
        }
        SkillNode {
            id: guides_dir.clone(),
            parent_id: None,
            dir_path: guides_dir.clone(),
            file_path: root_file_wp.to_string(),
            depth: 0,
            branch: None,
            is_root: true,
            is_builtin_branch: false,
            on_disk: true,
            // 根节点（本书综述）与一级分区总纲一样属性固定、强制常驻、无 /指令。
            name: default_root.name,
            description: parsed.description.unwrap_or(default_root.description),
            command: String::new(),
            trigger: SkillTrigger::Always,
            enabled: true,
            scope_paths: parsed.scope_paths,
            body: parsed.body,
            book_meta: Some(book_meta),
            children: Vec::new(),
        }
    } else {
        SkillNode {
            id: guides_dir.clone(),
            parent_id: None,
            dir_path: guides_dir.clone(),
            file_path: root_file_wp.to_string(),
            depth: 0,
            branch: None,
            is_root: true,
            is_builtin_branch: false,
            on_disk: false,
            name: default_root.name,
            description: default_root.description,
            command: default_root.command,
            trigger: default_root.trigger,
            enabled: default_root.enabled,
            scope_paths: default_root.scope_paths,
            body: default_root.body,
            book_meta: Some(BookMeta {
                title: manifest.title.clone(),
                genre: String::new(),
                style: String::new(),
                length: BookLength::Long,
                summary: String::new(),
                audience: String::new(),
            }),
            children: Vec::new(),
        }
    };

    for branch in SkillBranch::ALL {
        let branch_dir = format!("{guides_dir}/{}", branch.folder_name());
        let branch_dir_wp = WorkPath::new(&branch_dir)?;
        let branch_file_wp = WorkPath::new(format!("{branch_dir}/{SKILL_FILE_NAME}"))?;
        let template = default_branch_skill(branch);

        let mut branch_node = if let Some(raw) = read_skill_file_if_exists(root, &branch_file_wp)? {
            let mut node = build_disk_skill_node(
                &raw,
                branch_dir.clone(),
                branch_file_wp.to_string(),
                Some(root_node.id.clone()),
                1,
                Some(branch),
                true,
            );
            // 一级内置分支作为固定层级入口，名称与侧边栏一一对应、强制常驻、无 /指令。
            node.name = branch.guidance_name().to_owned();
            node.trigger = SkillTrigger::Always;
            node.enabled = true;
            node.command.clear();
            if node.description.is_empty() {
                node.description = template.description;
            }
            node
        } else {
            SkillNode {
                id: branch_dir.clone(),
                parent_id: Some(root_node.id.clone()),
                dir_path: branch_dir.clone(),
                file_path: branch_file_wp.to_string(),
                depth: 1,
                branch: Some(branch),
                is_root: false,
                is_builtin_branch: true,
                on_disk: false,
                name: template.name,
                description: template.description,
                command: template.command,
                trigger: template.trigger,
                enabled: template.enabled,
                scope_paths: template.scope_paths,
                body: template.body,
                book_meta: None,
                children: Vec::new(),
            }
        };

        branch_node.children = scan_child_skills(root, &branch_dir_wp, &branch_node.id, 2, branch)?;
        root_node.children.push(branch_node);
    }

    // 兼容既有旧指南：将直接位于 `指南/` 下且不属于四个固定分支的自定义子目录归入对应分支
    // （其中旧 `指南/资料/` 归入 `Before Guidance`（设定），其余旧顶层目录归入 `After Guidance`（正文））。
    let top_subdirs = list_subdirs(root, &guides_wp)?;
    for subdir in top_subdirs {
        let folder_name = subdir.as_str().rsplit('/').next().unwrap_or("");
        if SkillBranch::from_folder_name(folder_name).is_some() {
            continue;
        }
        let target_branch = if comparison_key(folder_name) == comparison_key("资料") {
            SkillBranch::Entry
        } else {
            SkillBranch::Manuscript
        };
        let skill_wp = WorkPath::new(format!("{}/{SKILL_FILE_NAME}", subdir.as_str()))?;
        if let Some(branch_node) = root_node
            .children
            .iter_mut()
            .find(|node| node.branch == Some(target_branch))
        {
            if let Some(raw) = read_skill_file_if_exists(root, &skill_wp)? {
                let mut node = build_disk_skill_node(
                    &raw,
                    subdir.to_string(),
                    skill_wp.to_string(),
                    Some(branch_node.id.clone()),
                    2,
                    Some(target_branch),
                    false,
                );
                node.children = scan_child_skills(root, &subdir, &node.id, 3, target_branch)?;
                branch_node.children.push(node);
            } else {
                let hoisted = scan_child_skills(root, &subdir, &branch_node.id, 2, target_branch)?;
                branch_node.children.extend(hoisted);
            }
        }
    }

    let mut used_commands = HashSet::new();
    deduplicate_commands(&mut root_node, &mut used_commands);

    Ok(SkillTree {
        work_id: manifest.id.clone(),
        guides_dir,
        root: root_node,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work::create_work;

    #[test]
    fn loads_virtual_defaults_without_writing_disk() {
        let temp = tempfile::tempdir().unwrap();
        let dir = create_work(temp.path(), "雨城", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest = crate::work::read_manifest(&dir).unwrap();

        let tree = load_skill_tree(&root, &manifest).unwrap();
        assert!(tree.root.is_root);
        assert!(!tree.root.on_disk);
        assert_eq!(tree.root.book_meta.as_ref().unwrap().title, "雨城");
        assert_eq!(tree.root.children.len(), 4);
        assert!(
            tree.root
                .children
                .iter()
                .all(|c| !c.on_disk && c.is_builtin_branch)
        );
        assert!(!dir.join("指南/SKILL.md").exists());
    }

    #[test]
    fn mounts_legacy_top_level_guides_and_deduplicates_commands() {
        let temp = tempfile::tempdir().unwrap();
        let dir = create_work(temp.path(), "兼容测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest = crate::work::read_manifest(&dir).unwrap();

        root.create_dir_all(&WorkPath::new("指南/克制文风").unwrap())
            .unwrap();
        root.write(
            &WorkPath::new("指南/克制文风/SKILL.md").unwrap(),
            "---\nname: 克制文风\ncommand: 文风\n---\n\n多写动作。\n".as_bytes(),
        )
        .unwrap();

        root.create_dir_all(&WorkPath::new("指南/正文/白描对白").unwrap())
            .unwrap();
        root.write(
            &WorkPath::new("指南/正文/白描对白/SKILL.md").unwrap(),
            "---\nname: 白描对白\ncommand: 文风\n---\n\n少用形容词。\n".as_bytes(),
        )
        .unwrap();

        let tree = load_skill_tree(&root, &manifest).unwrap();
        let ms = tree
            .root
            .children
            .iter()
            .find(|c| c.branch == Some(SkillBranch::Manuscript))
            .unwrap();
        assert_eq!(ms.name, "After Guidance");
        assert_eq!(ms.command, "");
        assert_eq!(ms.trigger, SkillTrigger::Always);
        assert!(ms.enabled);
        assert_eq!(ms.children.len(), 2);
        assert_eq!(ms.children[0].command, "文风");
        assert_eq!(ms.children[1].command, "文风-2");
    }

    #[test]
    fn mounts_legacy_material_guides_under_before_guidance() {
        let temp = tempfile::tempdir().unwrap();
        let dir = create_work(temp.path(), "旧资料指南兼容", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest = crate::work::read_manifest(&dir).unwrap();

        let mat_guide_dir = WorkPath::new("指南/资料").unwrap();
        root.create_dir_all(&mat_guide_dir).unwrap();
        root.write(
            &WorkPath::new("指南/资料/SKILL.md").unwrap(),
            "---\nname: 旧资料总纲\n---\n\n保留考据出处。\n".as_bytes(),
        )
        .unwrap();

        let tree = load_skill_tree(&root, &manifest).unwrap();
        assert_eq!(tree.root.children.len(), 4);
        let before = tree
            .root
            .children
            .iter()
            .find(|c| c.branch == Some(SkillBranch::Entry))
            .unwrap();
        assert_eq!(before.name, "Before Guidance");
        assert_eq!(before.children.len(), 1);
        assert_eq!(before.children[0].name, "旧资料总纲");
        assert!(!before.children[0].is_builtin_branch);

        let after = tree
            .root
            .children
            .iter()
            .find(|c| c.branch == Some(SkillBranch::Manuscript))
            .unwrap();
        assert!(after.children.is_empty());
    }
}
