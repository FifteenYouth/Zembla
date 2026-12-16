//! 作品 Skill 树读写、全书综述与系统回收站安全删改（均经 `WorkRoot` 边界）。

use crate::{
    Error, Result, db::WorkDb, encoding::detect_text, file_io::normalize_to_lf, index::scan_work,
    work::write_manifest, work_fs::WorkRoot,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, io::ErrorKind};
use zembla_core::{
    naming::{comparison_key, to_file_stem, validate_display_name},
    path::WorkPath,
    skill::{
        BookLength, BookMeta, SkillBranch, SkillTrigger, SkillWriteFields, default_branch_skill,
        default_root_skill, normalize_command_slug, parse_skill_document, serialize_skill_document,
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

/// 保存根 Skill 与全书元数据的输入。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SaveRootSkillInput {
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTrigger,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
    pub book_meta: BookMeta,
}

/// 保存非根 Skill 节点的输入。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SaveSkillNodeInput {
    pub file_path: String,
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTrigger,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
}

/// 创建子 Skill 节点的输入。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateChildSkillInput {
    pub parent_dir: String,
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTrigger,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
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

fn builtin_branch_for_file(file_path: &WorkPath, guides_dir: &str) -> Option<SkillBranch> {
    let target_key = comparison_key(file_path.as_str());
    let guides_key = comparison_key(guides_dir);
    SkillBranch::ALL.into_iter().find(|branch| {
        target_key
            == format!(
                "{guides_key}/{}/skill.md",
                comparison_key(branch.folder_name())
            )
    })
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

fn find_node<'a>(
    node: &'a SkillNode,
    predicate: &impl Fn(&SkillNode) -> bool,
) -> Option<&'a SkillNode> {
    if predicate(node) {
        return Some(node);
    }
    for child in &node.children {
        if let Some(found) = find_node(child, predicate) {
            return Some(found);
        }
    }
    None
}

/// 保存根 Skill（`指南/SKILL.md`），并在书名变化时同步更新 `zembla.json`。
pub fn save_root_skill(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &mut Manifest,
    input: SaveRootSkillInput,
) -> Result<SkillNode> {
    let trimmed_title = input.book_meta.title.trim().to_owned();
    validate_display_name(&trimmed_title)?;

    let mut meta = input.book_meta;
    meta.title = trimmed_title.clone();

    let guides_dir = normalized_guides_dir(manifest);
    let guides_wp = WorkPath::new(&guides_dir)?;
    let root_file_wp = WorkPath::new(format!("{guides_dir}/{SKILL_FILE_NAME}"))?;

    let existing = read_skill_file_if_exists(root, &root_file_wp)?;
    let existing_parsed = existing.as_deref().map(parse_skill_document);
    let default_root = default_root_skill(&trimmed_title);
    let desc = existing_parsed
        .as_ref()
        .and_then(|p| p.description.as_deref())
        .unwrap_or(&default_root.description);
    let scopes = existing_parsed
        .as_ref()
        .map(|p| p.scope_paths.clone())
        .unwrap_or_default();
    let serialized = serialize_skill_document(
        existing.as_deref(),
        &SkillWriteFields {
            name: &default_root.name,
            description: desc,
            command: None,
            trigger: SkillTrigger::Always,
            enabled: true,
            scope_paths: &scopes,
            book_meta: Some(&meta),
        },
        &input.body,
    )?;

    root.create_dir_all(&guides_wp)?;
    root.write(&root_file_wp, serialized.as_bytes())?;

    if manifest.title != trimmed_title {
        manifest.title = trimmed_title;
        write_manifest(root.path(), manifest)?;
    }
    scan_work(root, db, manifest)?;

    let tree = load_skill_tree(root, manifest)?;
    Ok(tree.root)
}

/// 保存一级分支或二级以下子节点的 `SKILL.md`。
pub fn save_skill_node(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    input: SaveSkillNodeInput,
) -> Result<SkillNode> {
    let guides_dir = normalized_guides_dir(manifest);
    let file_wp = WorkPath::new(&input.file_path)?;
    let guides_prefix = format!("{}/", comparison_key(&guides_dir));
    let root_file_key = comparison_key(&format!("{guides_dir}/{SKILL_FILE_NAME}"));
    let target_key = comparison_key(file_wp.as_str());

    if !target_key.starts_with(&guides_prefix) || target_key == root_file_key {
        return Err(Error::InvalidPath(
            "请使用对应分区的指南 SKILL.md 路径进行保存。".into(),
        ));
    }
    let file_name = file_wp.as_str().rsplit('/').next().unwrap_or("");
    if !file_name.eq_ignore_ascii_case(SKILL_FILE_NAME) {
        return Err(Error::InvalidPath("Skill 节点文件必须为 SKILL.md。".into()));
    }

    let (parent_dir, _) = file_wp
        .as_str()
        .rsplit_once('/')
        .ok_or_else(|| Error::InvalidPath("Skill 节点必须位于指南子目录中。".into()))?;
    let parent_wp = WorkPath::new(parent_dir)?;

    let existing = read_skill_file_if_exists(root, &file_wp)?;
    let serialized = if let Some(branch) = builtin_branch_for_file(&file_wp, &guides_dir) {
        let existing_parsed = existing.as_deref().map(parse_skill_document);
        let desc = existing_parsed
            .as_ref()
            .and_then(|p| p.description.as_deref())
            .unwrap_or_else(|| {
                if input.description.trim().is_empty() {
                    ""
                } else {
                    input.description.trim()
                }
            });
        let scopes = existing_parsed
            .as_ref()
            .map(|p| p.scope_paths.clone())
            .unwrap_or_default();
        serialize_skill_document(
            existing.as_deref(),
            &SkillWriteFields {
                name: branch.guidance_name(),
                description: desc,
                command: None,
                trigger: SkillTrigger::Always,
                enabled: true,
                scope_paths: &scopes,
                book_meta: None,
            },
            &input.body,
        )?
    } else {
        serialize_skill_document(
            existing.as_deref(),
            &SkillWriteFields {
                name: &input.name,
                description: &input.description,
                command: Some(&input.command),
                trigger: input.trigger,
                enabled: input.enabled,
                scope_paths: &input.scope_paths,
                book_meta: None,
            },
            &input.body,
        )?
    };

    root.create_dir_all(&parent_wp)?;
    root.write(&file_wp, serialized.as_bytes())?;
    scan_work(root, db, manifest)?;

    let tree = load_skill_tree(root, manifest)?;
    find_node(&tree.root, &|node| {
        comparison_key(&node.file_path) == target_key
    })
    .cloned()
    .ok_or_else(|| Error::InvalidPath("保存后未找到对应指南节点。".into()))
}

/// 在一级分支或任意深度的现有子 Skill 下创建子 Skill 目录（`depth >= 2`）。
pub fn create_child_skill(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    input: CreateChildSkillInput,
) -> Result<SkillNode> {
    validate_display_name(&input.name)?;
    let stem = to_file_stem(input.name.trim());
    if stem.is_empty() || stem.eq_ignore_ascii_case(".zembla") {
        return Err(Error::InvalidPath("请输入有效的 Skill 名称。".into()));
    }

    let guides_dir = normalized_guides_dir(manifest);
    let parent_wp = WorkPath::new(&input.parent_dir)?;
    let guides_key = comparison_key(&guides_dir);
    let parent_key = comparison_key(parent_wp.as_str());
    let prefix = format!("{guides_key}/");
    if parent_key == guides_key || !parent_key.starts_with(&prefix) {
        return Err(Error::InvalidPath(
            "只能在「正文 / 大纲 / 设定 / 工作台」四大分支或其子节点下新增子 Skill。".into(),
        ));
    }

    let child_dir = format!("{}/{stem}", parent_wp.as_str());
    let child_dir_wp = WorkPath::new(&child_dir)?;
    match root.inspect_entry(&child_dir_wp) {
        Ok(_) => return Err(Error::AlreadyExists),
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }

    let child_file_wp = WorkPath::new(format!("{child_dir}/{SKILL_FILE_NAME}"))?;
    let serialized = serialize_skill_document(
        None,
        &SkillWriteFields {
            name: &input.name,
            description: &input.description,
            command: Some(&input.command),
            trigger: input.trigger,
            enabled: input.enabled,
            scope_paths: &input.scope_paths,
            book_meta: None,
        },
        &input.body,
    )?;

    root.create_dir_all(&child_dir_wp)?;
    root.write(&child_file_wp, serialized.as_bytes())?;
    scan_work(root, db, manifest)?;

    let tree = load_skill_tree(root, manifest)?;
    let target_key = comparison_key(child_file_wp.as_str());
    find_node(&tree.root, &|node| {
        comparison_key(&node.file_path) == target_key
    })
    .cloned()
    .ok_or_else(|| Error::InvalidPath("创建后未找到新增的子 Skill 节点。".into()))
}

/// 将第二层及以下的子 Skill 目录移入系统回收站（禁止删除根节点和五个一级内置分支）。
pub fn delete_skill_node(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    dir_path: &str,
) -> Result<()> {
    let guides_dir = normalized_guides_dir(manifest);
    let target_wp = WorkPath::new(dir_path)?;
    let guides_key = comparison_key(&guides_dir);
    let target_key = comparison_key(target_wp.as_str());
    let prefix = format!("{guides_key}/");

    if target_key == guides_key || !target_key.starts_with(&prefix) {
        return Err(Error::InvalidPath(
            "不能删除指南根目录或目录之外的路径。".into(),
        ));
    }

    let relative = target_wp.as_str().get(guides_dir.len() + 1..).unwrap_or("");
    if !relative.contains('/') && SkillBranch::from_folder_name(relative).is_some() {
        return Err(Error::InvalidPath(
            "四个一级领域分支（正文 / 大纲 / 设定 / 工作台）为内置结构，不能删除。".into(),
        ));
    }

    root.trash_entry(&target_wp)?;
    scan_work(root, db, manifest)?;
    Ok(())
}

/// 将缺失的根 Skill 与五个一级默认分支 `SKILL.md` 原子落盘（不覆盖已有文件）。
pub fn initialize_default_skills(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
) -> Result<SkillTree> {
    let guides_dir = normalized_guides_dir(manifest);
    let guides_wp = WorkPath::new(&guides_dir)?;
    root.create_dir_all(&guides_wp)?;

    let root_file_wp = WorkPath::new(format!("{guides_dir}/{SKILL_FILE_NAME}"))?;
    if read_skill_file_if_exists(root, &root_file_wp)?.is_none() {
        let tmpl = default_root_skill(&manifest.title);
        let meta = BookMeta {
            title: manifest.title.clone(),
            genre: String::new(),
            style: String::new(),
            length: BookLength::Long,
            summary: String::new(),
            audience: String::new(),
        };
        let content = serialize_skill_document(
            None,
            &SkillWriteFields {
                name: &tmpl.name,
                description: &tmpl.description,
                command: None,
                trigger: tmpl.trigger,
                enabled: tmpl.enabled,
                scope_paths: &tmpl.scope_paths,
                book_meta: Some(&meta),
            },
            &tmpl.body,
        )?;
        root.write(&root_file_wp, content.as_bytes())?;
    }

    for branch in SkillBranch::ALL {
        let branch_dir = format!("{guides_dir}/{}", branch.folder_name());
        let branch_dir_wp = WorkPath::new(&branch_dir)?;
        root.create_dir_all(&branch_dir_wp)?;
        let branch_file_wp = WorkPath::new(format!("{branch_dir}/{SKILL_FILE_NAME}"))?;
        if read_skill_file_if_exists(root, &branch_file_wp)?.is_none() {
            let tmpl = default_branch_skill(branch);
            let content = serialize_skill_document(
                None,
                &SkillWriteFields {
                    name: &tmpl.name,
                    description: &tmpl.description,
                    command: None,
                    trigger: tmpl.trigger,
                    enabled: tmpl.enabled,
                    scope_paths: &tmpl.scope_paths,
                    book_meta: None,
                },
                &tmpl.body,
            )?;
            root.write(&branch_file_wp, content.as_bytes())?;
        }
    }

    scan_work(root, db, manifest)?;
    load_skill_tree(root, manifest)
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
    fn saves_root_syncs_manifest_title_and_supports_arbitrary_depth_tree() {
        let temp = tempfile::tempdir().unwrap();
        let dir = create_work(temp.path(), "旧书名", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let mut manifest = crate::work::read_manifest(&dir).unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let saved_root = save_root_skill(
            &root,
            &db,
            &mut manifest,
            SaveRootSkillInput {
                name: "试图修改根名称".into(),
                description: "全书基调".into(),
                command: "综述".into(),
                trigger: SkillTrigger::Manual,
                enabled: false,
                scope_paths: vec![],
                body: "# 新书名综述".into(),
                book_meta: BookMeta {
                    title: "新雨城".into(),
                    genre: "悬疑".into(),
                    style: "冷峻".into(),
                    length: BookLength::Long,
                    summary: "十年旧案".into(),
                    audience: "成人读者".into(),
                },
            },
        )
        .unwrap();
        assert!(saved_root.on_disk);
        assert_eq!(saved_root.name, "本书综述");
        assert!(saved_root.command.is_empty());
        assert_eq!(saved_root.trigger, SkillTrigger::Always);
        assert!(saved_root.enabled);
        assert_eq!(saved_root.body, "# 新书名综述");
        assert_eq!(manifest.title, "新雨城");
        assert_eq!(crate::work::read_manifest(&dir).unwrap().title, "新雨城");

        // 第二层：正文 -> 服装描写
        let layer2 = create_child_skill(
            &root,
            &db,
            &manifest,
            CreateChildSkillInput {
                parent_dir: "指南/正文".into(),
                name: "服装描写".into(),
                description: "人物服饰质感与时代考据".into(),
                command: "服装描写".into(),
                trigger: SkillTrigger::Manual,
                enabled: true,
                scope_paths: vec!["正文".into()],
                body: "描写衣物需注重材质与时代感。".into(),
            },
        )
        .unwrap();
        assert_eq!(layer2.depth, 2);
        assert_eq!(layer2.branch, Some(SkillBranch::Manuscript));

        // 第三层：正文 -> 服装描写 -> 雨衣细节
        let layer3 = create_child_skill(
            &root,
            &db,
            &manifest,
            CreateChildSkillInput {
                parent_dir: layer2.dir_path.clone(),
                name: "雨衣细节".into(),
                description: "油布雨衣质感".into(),
                command: "雨衣".into(),
                trigger: SkillTrigger::Manual,
                enabled: true,
                scope_paths: vec![],
                body: "强调雨水顺衣摆滴落的声响。".into(),
            },
        )
        .unwrap();
        assert_eq!(layer3.depth, 3);
        assert_eq!(layer3.parent_id.as_deref(), Some(layer2.id.as_str()));

        // 不能删除根目录或一级分支
        assert!(delete_skill_node(&root, &db, &manifest, "指南").is_err());
        assert!(delete_skill_node(&root, &db, &manifest, "指南/正文").is_err());

        // 可以安全回收第三层子 Skill
        delete_skill_node(&root, &db, &manifest, &layer3.dir_path).unwrap();
        let reloaded = load_skill_tree(&root, &manifest).unwrap();
        let ms = reloaded
            .root
            .children
            .iter()
            .find(|c| c.branch == Some(SkillBranch::Manuscript))
            .unwrap();
        assert_eq!(ms.children.len(), 1);
        assert!(ms.children[0].children.is_empty());
    }

    #[test]
    fn mounts_legacy_top_level_guides_under_manuscript_and_locks_builtin_branch_properties() {
        let temp = tempfile::tempdir().unwrap();
        let dir = create_work(temp.path(), "兼容测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest = crate::work::read_manifest(&dir).unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let legacy_dir = WorkPath::new("指南/克制文风").unwrap();
        root.create_dir_all(&legacy_dir).unwrap();
        root.write(
            &WorkPath::new("指南/克制文风/SKILL.md").unwrap(),
            "---\nname: 克制文风\ncommand: 文风\n---\n\n多写动作。\n".as_bytes(),
        )
        .unwrap();

        create_child_skill(
            &root,
            &db,
            &manifest,
            CreateChildSkillInput {
                parent_dir: "指南/正文".into(),
                name: "白描对白".into(),
                description: String::new(),
                command: "文风".into(),
                trigger: SkillTrigger::Manual,
                enabled: true,
                scope_paths: vec![],
                body: "少用形容词。".into(),
            },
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

        // 修改内置分支时只能改正文，无法更改名称/触发/停用/命令
        let saved_branch = save_skill_node(
            &root,
            &db,
            &manifest,
            SaveSkillNodeInput {
                file_path: ms.file_path.clone(),
                name: "试图改名".into(),
                description: String::new(),
                command: "试图加指令".into(),
                trigger: SkillTrigger::Manual,
                enabled: false,
                scope_paths: vec!["正文".into()],
                body: "# 新的正文总纲\n\n仅内容可更新。".into(),
            },
        )
        .unwrap();
        assert_eq!(saved_branch.name, "After Guidance");
        assert_eq!(saved_branch.command, "");
        assert_eq!(saved_branch.trigger, SkillTrigger::Always);
        assert!(saved_branch.enabled);
        assert_eq!(saved_branch.body, "# 新的正文总纲\n\n仅内容可更新。");

        let init_tree = initialize_default_skills(&root, &db, &manifest).unwrap();
        assert!(init_tree.root.on_disk);
        assert!(init_tree.root.command.is_empty());
        assert!(
            init_tree
                .root
                .children
                .iter()
                .all(|c| c.on_disk && c.command.is_empty())
        );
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
