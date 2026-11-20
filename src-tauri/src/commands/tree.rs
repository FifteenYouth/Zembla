//! 文件树查询与操作命令（T2.3 / T2.4）。只做参数校验、类型转换和异步调度，业务逻辑在 storage 层。

use crate::error::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::Arc;
use zembla_core::{path::WorkPath, tree::NodeStatus};
use zembla_storage::{
    db::WorkDb,
    fs_ops::{AffectedLinkFile, ImpactPreview},
    tree::{OutlineNodeKind, OutlineTreeNode, ResourceGroup, ResourceTreeNode, WorkTree},
    work_fs::WorkRoot,
};

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TreeNodeStatus {
    Draft,
    Revising,
    Done,
}

impl From<NodeStatus> for TreeNodeStatus {
    fn from(value: NodeStatus) -> Self {
        match value {
            NodeStatus::Draft => Self::Draft,
            NodeStatus::Revising => Self::Revising,
            NodeStatus::Done => Self::Done,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum OutlineNodeKindInfo {
    Root,
    Container,
    Chapter,
}

impl From<OutlineNodeKind> for OutlineNodeKindInfo {
    fn from(value: OutlineNodeKind) -> Self {
        match value {
            OutlineNodeKind::Root => Self::Root,
            OutlineNodeKind::Container => Self::Container,
            OutlineNodeKind::Chapter => Self::Chapter,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct OutlineTreeNodeInfo {
    pub id: String,
    pub label: String,
    pub title: String,
    pub kind: OutlineNodeKindInfo,
    pub depth: u32,
    pub outline_path: Option<String>,
    pub manuscript_path: Option<String>,
    pub status: Option<TreeNodeStatus>,
    pub chapter_count: u32,
    pub children: Vec<OutlineTreeNodeInfo>,
}

impl From<OutlineTreeNode> for OutlineTreeNodeInfo {
    fn from(node: OutlineTreeNode) -> Self {
        Self {
            id: node.id,
            label: node.label,
            title: node.title,
            kind: node.kind.into(),
            depth: u32::try_from(node.depth).unwrap_or(u32::MAX),
            outline_path: node.outline_path,
            manuscript_path: node.manuscript_path,
            status: node.status.map(Into::into),
            chapter_count: u32::try_from(node.chapter_count).unwrap_or(u32::MAX),
            children: node.children.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct ResourceTreeNodeInfo {
    pub id: String,
    pub label: String,
    pub path: Option<String>,
    pub is_dir: bool,
    pub file_count: u32,
    pub status: Option<TreeNodeStatus>,
    pub children: Vec<ResourceTreeNodeInfo>,
}

impl From<ResourceTreeNode> for ResourceTreeNodeInfo {
    fn from(node: ResourceTreeNode) -> Self {
        Self {
            id: node.id,
            label: node.label,
            path: node.path,
            is_dir: node.is_dir,
            file_count: u32::try_from(node.file_count).unwrap_or(u32::MAX),
            status: node.status.map(Into::into),
            children: node.children.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct ResourceGroupInfo {
    pub id: String,
    pub label: String,
    pub file_count: u32,
    pub items: Vec<ResourceTreeNodeInfo>,
}

impl From<ResourceGroup> for ResourceGroupInfo {
    fn from(group: ResourceGroup) -> Self {
        Self {
            id: group.id,
            label: group.label,
            file_count: u32::try_from(group.file_count).unwrap_or(u32::MAX),
            items: group.items.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct LevelDefInfo {
    pub key: String,
    pub name: String,
    pub numbering: String,
    pub style: String,
}

impl From<zembla_core::work::LevelDef> for LevelDefInfo {
    fn from(l: zembla_core::work::LevelDef) -> Self {
        Self {
            key: l.key,
            name: l.name,
            numbering: l.numbering,
            style: l.style,
        }
    }
}

impl From<LevelDefInfo> for zembla_core::work::LevelDef {
    fn from(l: LevelDefInfo) -> Self {
        Self {
            key: l.key,
            name: l.name,
            numbering: l.numbering,
            style: l.style,
            extra: Default::default(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct LevelDefInput {
    pub key: String,
    pub name: String,
    pub numbering: String,
    pub style: String,
}

impl From<LevelDefInput> for zembla_core::work::LevelDef {
    fn from(l: LevelDefInput) -> Self {
        Self {
            key: l.key,
            name: l.name,
            numbering: l.numbering,
            style: l.style,
            extra: Default::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct WorkTreeInfo {
    pub work_title: String,
    pub levels: Vec<LevelDefInfo>,
    pub outline_root: OutlineTreeNodeInfo,
    pub groups: Vec<ResourceGroupInfo>,
}

impl From<WorkTree> for WorkTreeInfo {
    fn from(tree: WorkTree) -> Self {
        Self {
            work_title: tree.work_title,
            levels: tree.levels.into_iter().map(Into::into).collect(),
            outline_root: tree.outline_root.into(),
            groups: tree.groups.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct MovedChapterPlanInfo {
    pub chapter_title: String,
    pub source_outline_path: String,
    pub target_outline_path: String,
    pub source_manuscript_path: Option<String>,
    pub target_manuscript_path: Option<String>,
}

impl From<zembla_storage::fs_ops::MovedChapterPlan> for MovedChapterPlanInfo {
    fn from(p: zembla_storage::fs_ops::MovedChapterPlan) -> Self {
        Self {
            chapter_title: p.chapter_title,
            source_outline_path: p.source_outline_path,
            target_outline_path: p.target_outline_path,
            source_manuscript_path: p.source_manuscript_path,
            target_manuscript_path: p.target_manuscript_path,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct InsertLevelStepPlanInfo {
    pub volume_name: String,
    pub volume_outline_path: String,
    pub default_container_name: String,
    pub default_container_outline_dir: String,
    pub chapters: Vec<MovedChapterPlanInfo>,
}

impl From<zembla_storage::fs_ops::InsertLevelStepPlan> for InsertLevelStepPlanInfo {
    fn from(p: zembla_storage::fs_ops::InsertLevelStepPlan) -> Self {
        Self {
            volume_name: p.volume_name,
            volume_outline_path: p.volume_outline_path,
            default_container_name: p.default_container_name,
            default_container_outline_dir: p.default_container_outline_dir,
            chapters: p.chapters.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct InsertLevelPreviewInfo {
    pub before_levels: Vec<LevelDefInfo>,
    pub after_levels: Vec<LevelDefInfo>,
    pub affected_volumes: Vec<String>,
    pub moved_chapters_count: u32,
    pub plans: Vec<InsertLevelStepPlanInfo>,
    pub warnings: Vec<String>,
}

impl From<zembla_storage::fs_ops::InsertLevelPreview> for InsertLevelPreviewInfo {
    fn from(p: zembla_storage::fs_ops::InsertLevelPreview) -> Self {
        Self {
            before_levels: p.before_levels.into_iter().map(Into::into).collect(),
            after_levels: p.after_levels.into_iter().map(Into::into).collect(),
            affected_volumes: p.affected_volumes,
            moved_chapters_count: u32::try_from(p.moved_chapters_count).unwrap_or(u32::MAX),
            plans: p.plans.into_iter().map(Into::into).collect(),
            warnings: p.warnings,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PromotedChapterPlanInfo {
    pub chapter_title: String,
    pub source_outline_path: String,
    pub target_outline_path: String,
    pub source_manuscript_path: Option<String>,
    pub target_manuscript_path: Option<String>,
}

impl From<zembla_storage::fs_ops::PromotedChapterPlan> for PromotedChapterPlanInfo {
    fn from(p: zembla_storage::fs_ops::PromotedChapterPlan) -> Self {
        Self {
            chapter_title: p.chapter_title,
            source_outline_path: p.source_outline_path,
            target_outline_path: p.target_outline_path,
            source_manuscript_path: p.source_manuscript_path,
            target_manuscript_path: p.target_manuscript_path,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PreservedOutlineSnippetInfo {
    pub container_name: String,
    pub outline_path: String,
    pub destination_archive_path: String,
    pub summary_snippet: String,
}

impl From<zembla_storage::fs_ops::PreservedOutlineInfo> for PreservedOutlineSnippetInfo {
    fn from(p: zembla_storage::fs_ops::PreservedOutlineInfo) -> Self {
        Self {
            container_name: p.container_name,
            outline_path: p.outline_path,
            destination_archive_path: p.destination_archive_path,
            summary_snippet: p.summary_snippet,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct RemoveLevelStepPlanInfo {
    pub volume_name: String,
    pub removed_containers: Vec<String>,
    pub chapters: Vec<PromotedChapterPlanInfo>,
}

impl From<zembla_storage::fs_ops::RemoveLevelStepPlan> for RemoveLevelStepPlanInfo {
    fn from(p: zembla_storage::fs_ops::RemoveLevelStepPlan) -> Self {
        Self {
            volume_name: p.volume_name,
            removed_containers: p.removed_containers,
            chapters: p.chapters.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct RemoveLevelPreviewInfo {
    pub before_levels: Vec<LevelDefInfo>,
    pub after_levels: Vec<LevelDefInfo>,
    pub removed_level: LevelDefInfo,
    pub affected_containers: Vec<String>,
    pub promoted_chapters_count: u32,
    pub plans: Vec<RemoveLevelStepPlanInfo>,
    pub preserved_outlines: Vec<PreservedOutlineSnippetInfo>,
    pub conflicts: Vec<String>,
}

impl From<zembla_storage::fs_ops::RemoveLevelPreview> for RemoveLevelPreviewInfo {
    fn from(p: zembla_storage::fs_ops::RemoveLevelPreview) -> Self {
        Self {
            before_levels: p.before_levels.into_iter().map(Into::into).collect(),
            after_levels: p.after_levels.into_iter().map(Into::into).collect(),
            removed_level: p.removed_level.into(),
            affected_containers: p.affected_containers,
            promoted_chapters_count: u32::try_from(p.promoted_chapters_count).unwrap_or(u32::MAX),
            plans: p.plans.into_iter().map(Into::into).collect(),
            preserved_outlines: p.preserved_outlines.into_iter().map(Into::into).collect(),
            conflicts: p.conflicts,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct AffectedLinkFileInfo {
    pub path: String,
    pub match_count: u32,
}

impl From<AffectedLinkFile> for AffectedLinkFileInfo {
    fn from(value: AffectedLinkFile) -> Self {
        Self {
            path: value.path,
            match_count: u32::try_from(value.match_count).unwrap_or(u32::MAX),
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct ImpactPreviewInfo {
    pub affected_links: Vec<AffectedLinkFileInfo>,
    pub delete_targets: Vec<String>,
}

impl From<ImpactPreview> for ImpactPreviewInfo {
    fn from(value: ImpactPreview) -> Self {
        Self {
            affected_links: value.affected_links.into_iter().map(Into::into).collect(),
            delete_targets: value.delete_targets,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct TreeMutationResult {
    pub tree: WorkTreeInfo,
    pub target_path: String,
    pub path_length_warning: bool,
}

fn active_work_context(
    services: &tauri::State<'_, crate::state::WorkServices>,
) -> Result<
    (
        std::path::PathBuf,
        Arc<WorkDb>,
        zembla_core::work::Manifest,
        bool,
    ),
    AppError,
> {
    let manager = services
        .manager
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
    let Some(session) = manager.active() else {
        return Err(AppError::new(ErrorCode::NotFound, "请先打开一部作品。"));
    };
    let Some(path) = manager.active_path() else {
        return Err(AppError::new(ErrorCode::NotFound, "请先打开一部作品。"));
    };
    Ok((
        path.clone(),
        Arc::clone(session.db()),
        session.manifest().clone(),
        session.read_only(),
    ))
}

fn ensure_writable(read_only: bool) -> Result<(), AppError> {
    if read_only {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "当前作品处于只读模式，不能修改文件。",
        ));
    }
    Ok(())
}

/// 读取当前已打开作品的合并文件树（大纲与正文合并，其余按分组列出）。
#[tauri::command]
#[specta::specta]
pub async fn tree_list(
    services: tauri::State<'_, crate::state::WorkServices>,
) -> Result<WorkTreeInfo, AppError> {
    let (work_path, db, manifest, _) = active_work_context(&services)?;
    let tree = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        zembla_storage::tree::build_work_tree(&root, &db, &manifest)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "读取文件树时发生错误。").with_detail(e.to_string())
    })?
    .map_err(AppError::from)?;

    Ok(tree.into())
}

/// 改名或删除前预览受影响的链接文件与将删除的文件列表。
#[tauri::command]
#[specta::specta]
pub async fn tree_preview_impact(
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
) -> Result<ImpactPreviewInfo, AppError> {
    let (work_path, db, manifest, _) = active_work_context(&services)?;
    let target = WorkPath::new(path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;
    let preview = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        zembla_storage::fs_ops::preview_impact(&root, &db, &manifest, &target)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "检查影响范围时发生错误。").with_detail(e.to_string())
    })?
    .map_err(AppError::from)?;

    Ok(preview.into())
}

/// 新建大纲节点或资源文件，返回最新文件树与目标路径。
#[tauri::command]
#[specta::specta]
pub async fn tree_create_node(
    services: tauri::State<'_, crate::state::WorkServices>,
    parent_path: Option<String>,
    group: String,
    display_name: String,
) -> Result<TreeMutationResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let parent_wp = match parent_path {
        Some(p) if !p.is_empty() => {
            Some(WorkPath::new(p).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?)
        }
        _ => None,
    };

    let (tree, outcome) =
        tauri::async_runtime::spawn_blocking(move || -> zembla_storage::Result<_> {
            let root = WorkRoot::new(&work_path)?;
            let outcome = zembla_storage::fs_ops::create_node(
                &root,
                &db,
                &manifest,
                parent_wp.as_ref(),
                &group,
                &display_name,
            )?;
            let tree = zembla_storage::tree::build_work_tree(&root, &db, &manifest)?;
            Ok((tree, outcome))
        })
        .await
        .map_err(|e| {
            AppError::new(ErrorCode::Internal, "新建节点时发生错误。").with_detail(e.to_string())
        })?
        .map_err(AppError::from)?;

    Ok(TreeMutationResult {
        tree: tree.into(),
        target_path: outcome.target_path.as_str().to_owned(),
        path_length_warning: outcome.path_length_warning,
    })
}

/// 改名大纲节点（同步正文侧）或资源文件，返回最新文件树。
#[tauri::command]
#[specta::specta]
pub async fn tree_rename_node(
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
    new_display_name: String,
) -> Result<TreeMutationResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let target = WorkPath::new(path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;

    let (tree, outcome) =
        tauri::async_runtime::spawn_blocking(move || -> zembla_storage::Result<_> {
            let root = WorkRoot::new(&work_path)?;
            let outcome = zembla_storage::fs_ops::rename_node(
                &root,
                &db,
                &manifest,
                &target,
                &new_display_name,
            )?;
            let tree = zembla_storage::tree::build_work_tree(&root, &db, &manifest)?;
            Ok((tree, outcome))
        })
        .await
        .map_err(|e| {
            AppError::new(ErrorCode::Internal, "改名时发生错误。").with_detail(e.to_string())
        })?
        .map_err(AppError::from)?;

    Ok(TreeMutationResult {
        tree: tree.into(),
        target_path: outcome.target_path.as_str().to_owned(),
        path_length_warning: outcome.path_length_warning,
    })
}

/// 删除节点或资源文件（移入系统回收站），返回最新文件树。
#[tauri::command]
#[specta::specta]
pub async fn tree_delete_node(
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
) -> Result<WorkTreeInfo, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let target = WorkPath::new(path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;

    let tree = tauri::async_runtime::spawn_blocking(move || -> zembla_storage::Result<_> {
        let root = WorkRoot::new(&work_path)?;
        zembla_storage::fs_ops::delete_node(&root, &db, &manifest, &target)?;
        zembla_storage::tree::build_work_tree(&root, &db, &manifest)
    })
    .await
    .map_err(|e| AppError::new(ErrorCode::Internal, "删除时发生错误。").with_detail(e.to_string()))?
    .map_err(AppError::from)?;

    Ok(tree.into())
}

/// 按新顺序重编号同级大纲与正文节点，返回最新文件树。
#[tauri::command]
#[specta::specta]
pub async fn tree_reorder_nodes(
    services: tauri::State<'_, crate::state::WorkServices>,
    parent_path: Option<String>,
    ordered_paths: Vec<String>,
) -> Result<WorkTreeInfo, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let parent_wp = match parent_path {
        Some(p) if !p.is_empty() => {
            Some(WorkPath::new(p).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?)
        }
        _ => None,
    };
    let ordered_wps: Vec<WorkPath> = ordered_paths
        .into_iter()
        .map(|p| WorkPath::new(p).map_err(|e| AppError::from(zembla_storage::Error::from(e))))
        .collect::<Result<Vec<_>, _>>()?;

    let tree = tauri::async_runtime::spawn_blocking(move || -> zembla_storage::Result<_> {
        let root = WorkRoot::new(&work_path)?;
        zembla_storage::fs_ops::reorder_outline_nodes(
            &root,
            &db,
            &manifest,
            parent_wp.as_ref(),
            &ordered_wps,
        )?;
        zembla_storage::tree::build_work_tree(&root, &db, &manifest)
    })
    .await
    .map_err(|e| AppError::new(ErrorCode::Internal, "排序时发生错误。").with_detail(e.to_string()))?
    .map_err(AppError::from)?;

    Ok(tree.into())
}

/// 移动大纲（与正文）节点至目标父节点，返回最新文件树与目标路径。
#[tauri::command]
#[specta::specta]
pub async fn tree_move_node(
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
    target_parent_path: Option<String>,
) -> Result<TreeMutationResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let target = WorkPath::new(path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;
    let target_parent = match target_parent_path {
        Some(p) if !p.is_empty() => {
            Some(WorkPath::new(p).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?)
        }
        _ => None,
    };

    let (tree, outcome) =
        tauri::async_runtime::spawn_blocking(move || -> zembla_storage::Result<_> {
            let root = WorkRoot::new(&work_path)?;
            let outcome = zembla_storage::fs_ops::move_node(
                &root,
                &db,
                &manifest,
                &target,
                target_parent.as_ref(),
            )?;
            let tree = zembla_storage::tree::build_work_tree(&root, &db, &manifest)?;
            Ok((tree, outcome))
        })
        .await
        .map_err(|e| {
            AppError::new(ErrorCode::Internal, "移动节点时发生错误。").with_detail(e.to_string())
        })?
        .map_err(AppError::from)?;

    Ok(TreeMutationResult {
        tree: tree.into(),
        target_path: outcome.target_path.as_str().to_owned(),
        path_length_warning: outcome.path_length_warning,
    })
}

/// 获取当前作品的层级定义列表。
#[tauri::command]
#[specta::specta]
pub async fn hierarchy_get_levels(
    services: tauri::State<'_, crate::state::WorkServices>,
) -> Result<Vec<LevelDefInfo>, AppError> {
    let (_, _, manifest, _) = active_work_context(&services)?;
    Ok(manifest.levels.into_iter().map(Into::into).collect())
}

/// 更新作品层级定义（空作品配置或纯重命名/改编号样式），返回更新后的文件树。
#[tauri::command]
#[specta::specta]
pub async fn hierarchy_update_levels(
    services: tauri::State<'_, crate::state::WorkServices>,
    new_levels: Vec<LevelDefInput>,
) -> Result<WorkTreeInfo, AppError> {
    let (work_path, db, mut manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let core_levels: Vec<zembla_core::work::LevelDef> =
        new_levels.into_iter().map(Into::into).collect();

    let (tree, updated_manifest) =
        tauri::async_runtime::spawn_blocking(move || -> zembla_storage::Result<_> {
            let root = WorkRoot::new(&work_path)?;
            zembla_storage::fs_ops::update_level_definitions(
                &root,
                &db,
                &mut manifest,
                core_levels,
            )?;
            let tree = zembla_storage::tree::build_work_tree(&root, &db, &manifest)?;
            Ok((tree, manifest))
        })
        .await
        .map_err(|e| {
            AppError::new(ErrorCode::Internal, "更新层级定义时发生错误。")
                .with_detail(e.to_string())
        })?
        .map_err(AppError::from)?;

    if let Ok(mut manager) = services.manager.lock() {
        if let Some(session) = manager.active_mut() {
            session.set_manifest(updated_manifest);
        }
    }

    Ok(tree.into())
}

/// 预览插入全书层级的影响范围与搬迁计划。
#[tauri::command]
#[specta::specta]
pub async fn hierarchy_preview_insert_level(
    services: tauri::State<'_, crate::state::WorkServices>,
    insert_index: u32,
    new_level: LevelDefInput,
    default_container_name: String,
) -> Result<InsertLevelPreviewInfo, AppError> {
    let (work_path, db, manifest, _) = active_work_context(&services)?;
    let preview = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        let core_level: zembla_core::work::LevelDef = new_level.into();
        zembla_storage::fs_ops::preview_insert_level(
            &root,
            &db,
            &manifest,
            insert_index as usize,
            core_level,
            &default_container_name,
        )
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "预览插入层级时发生错误。").with_detail(e.to_string())
    })?
    .map_err(AppError::from)?;

    Ok(preview.into())
}

/// 执行插入全书层级操作，更新作品结构与文件树。
#[tauri::command]
#[specta::specta]
pub async fn hierarchy_execute_insert_level(
    services: tauri::State<'_, crate::state::WorkServices>,
    insert_index: u32,
    new_level: LevelDefInput,
    default_container_name: String,
) -> Result<WorkTreeInfo, AppError> {
    let (work_path, db, mut manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;

    let (tree, updated_manifest) =
        tauri::async_runtime::spawn_blocking(move || -> zembla_storage::Result<_> {
            let root = WorkRoot::new(&work_path)?;
            let core_level: zembla_core::work::LevelDef = new_level.into();
            zembla_storage::fs_ops::execute_insert_level(
                &root,
                &db,
                &mut manifest,
                insert_index as usize,
                core_level,
                &default_container_name,
            )?;
            let tree = zembla_storage::tree::build_work_tree(&root, &db, &manifest)?;
            Ok((tree, manifest))
        })
        .await
        .map_err(|e| {
            AppError::new(ErrorCode::Internal, "执行插入层级时发生错误。")
                .with_detail(e.to_string())
        })?
        .map_err(AppError::from)?;

    if let Ok(mut manager) = services.manager.lock() {
        if let Some(session) = manager.active_mut() {
            session.set_manifest(updated_manifest);
        }
    }

    Ok(tree.into())
}

/// 预览删除全书某个中间层级的影响范围与提升计划。
#[tauri::command]
#[specta::specta]
pub async fn hierarchy_preview_remove_level(
    services: tauri::State<'_, crate::state::WorkServices>,
    remove_index: u32,
) -> Result<RemoveLevelPreviewInfo, AppError> {
    let (work_path, db, manifest, _) = active_work_context(&services)?;
    let preview = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        zembla_storage::fs_ops::preview_remove_level(&root, &db, &manifest, remove_index as usize)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "预览删除层级时发生错误。").with_detail(e.to_string())
    })?
    .map_err(AppError::from)?;

    Ok(preview.into())
}

/// 执行删除全书某个中间层级操作，更新作品结构与文件树。
#[tauri::command]
#[specta::specta]
pub async fn hierarchy_execute_remove_level(
    services: tauri::State<'_, crate::state::WorkServices>,
    remove_index: u32,
) -> Result<WorkTreeInfo, AppError> {
    let (work_path, db, mut manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;

    let (tree, updated_manifest) =
        tauri::async_runtime::spawn_blocking(move || -> zembla_storage::Result<_> {
            let root = WorkRoot::new(&work_path)?;
            zembla_storage::fs_ops::execute_remove_level(
                &root,
                &db,
                &mut manifest,
                remove_index as usize,
            )?;
            let tree = zembla_storage::tree::build_work_tree(&root, &db, &manifest)?;
            Ok((tree, manifest))
        })
        .await
        .map_err(|e| {
            AppError::new(ErrorCode::Internal, "执行删除层级时发生错误。")
                .with_detail(e.to_string())
        })?
        .map_err(AppError::from)?;

    if let Ok(mut manager) = services.manager.lock() {
        if let Some(session) = manager.active_mut() {
            session.set_manifest(updated_manifest);
        }
    }

    Ok(tree.into())
}
