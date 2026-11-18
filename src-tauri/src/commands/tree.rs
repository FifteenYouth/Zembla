//! 文件树查询命令（T2.3）。只做参数校验、类型转换和异步调度，业务逻辑在 storage 层。

use crate::error::{AppError, ErrorCode};
use serde::Serialize;
use specta::Type;
use std::sync::Arc;
use zembla_core::tree::NodeStatus;
use zembla_storage::{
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

#[derive(Debug, Clone, Serialize, Type)]
pub struct WorkTreeInfo {
    pub work_title: String,
    pub outline_root: OutlineTreeNodeInfo,
    pub groups: Vec<ResourceGroupInfo>,
}

impl From<WorkTree> for WorkTreeInfo {
    fn from(tree: WorkTree) -> Self {
        Self {
            work_title: tree.work_title,
            outline_root: tree.outline_root.into(),
            groups: tree.groups.into_iter().map(Into::into).collect(),
        }
    }
}

/// 读取当前已打开作品的合并文件树（大纲与正文合并，其余按分组列出）。
#[tauri::command]
#[specta::specta]
pub async fn tree_list(
    services: tauri::State<'_, crate::state::WorkServices>,
) -> Result<WorkTreeInfo, AppError> {
    let (work_path, db, manifest) = {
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
        (
            path.clone(),
            Arc::clone(session.db()),
            session.manifest().clone(),
        )
    };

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
