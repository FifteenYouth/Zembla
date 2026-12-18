//! Home 的 /organize。仅整理分区外的旧文档，不赋予模型通用移动权限。
use crate::{
    Error, Result,
    agent::materials::{MAX_MATERIAL_BYTES, parse_document},
    db::WorkDb,
    index::{get_file_by_path, list_active_files, scan_work},
    op_log::{OpKind, OpPlan, PlannedStep, execute_op},
    work_fs::WorkRoot,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use zembla_core::{
    naming::comparison_key,
    path::WorkPath,
    work::{FileKind, Manifest, classify_file},
};

#[derive(Serialize)]
pub struct Candidate {
    pub path: WorkPath,
    pub base_hash: String,
}

pub struct Move {
    pub source: WorkPath,
    pub destination: WorkPath,
    pub base_hash: String,
}

fn visible(path: &str) -> bool {
    !path
        .split('/')
        .any(|part| part.starts_with('.') || part.eq_ignore_ascii_case("node_modules"))
}

fn under(path: &str, directory: &str) -> bool {
    let dir = comparison_key(directory.trim_matches('/'));
    !dir.is_empty() && comparison_key(path).starts_with(&format!("{dir}/"))
}

fn eligible(path: &WorkPath, manifest: &Manifest) -> bool {
    let g = &manifest.groups;
    let rel = path.as_str();
    visible(rel)
        && ![
            &g.outline,
            &g.manuscript,
            &g.entries,
            &g.materials,
            &g.guides,
            &g.workbench,
            &g.inbox,
        ]
        .iter()
        .any(|dir| under(rel, dir))
        && rel.rsplit_once('.').is_some_and(|(_, ext)| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "md" | "markdown" | "txt" | "doc" | "docx" | "rtf" | "pdf" | "epub" | "odt"
            )
        })
}

/// 只使用现有索引。哈希只用于本地复核，不发给模型。
pub fn inventory(db: &WorkDb, manifest: &Manifest) -> Result<Vec<Candidate>> {
    Ok(list_active_files(db)?
        .into_iter()
        .filter(|item| eligible(&item.path, manifest))
        .map(|item| Candidate {
            path: item.path,
            base_hash: item.content_hash,
        })
        .collect())
}

#[derive(Serialize)]
pub struct Document {
    pub text: String,
    pub warning: Option<String>,
}

impl Document {
    fn unavailable(message: &str) -> Self {
        Self {
            text: String::new(),
            warning: Some(message.into()),
        }
    }
}

/// 只读本轮清单内的版本。普通助手的读文件权限保持不变。
pub fn read_document(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
    base_hash: &str,
) -> Result<Document> {
    if !eligible(path, manifest) {
        return Err(Error::InvalidPath("只能读取分区外的旧文档。".into()));
    }
    if !get_file_by_path(db, path)?
        .is_some_and(|f| f.deleted_at.is_none() && f.content_hash == base_hash)
    {
        return Err(Error::Conflict(path.to_string()));
    }
    let ext = path
        .as_str()
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "doc" | "odt") {
        return Ok(Document::unavailable("暂不支持提取此格式的正文。"));
    }
    let bytes = root.read_head(path, MAX_MATERIAL_BYTES + 1)?;
    if bytes.len() > MAX_MATERIAL_BYTES {
        return Ok(Document::unavailable("超过 20 MiB 的单文件提取上限。"));
    }
    if blake3::hash(&bytes).to_hex().as_str() != base_hash {
        return Err(Error::Conflict(path.to_string()));
    }
    match parse_document(&ext, &bytes) {
        Ok((_, Some(warning))) => Ok(Document::unavailable(&warning)),
        Ok((text, None)) if !text.trim().is_empty() && !text.contains('\0') => Ok(Document {
            text,
            warning: None,
        }),
        Ok(_) => Ok(Document::unavailable("没有可读正文。")),
        Err(_) => Ok(Document::unavailable("无法提取正文，文件可能损坏或加密。")),
    }
}

pub struct Plan {
    steps: Vec<PlannedStep>,
    sources: Vec<(String, WorkPath, String)>,
}

pub fn prepare(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    moves: Vec<Move>,
) -> Result<Plan> {
    if moves.is_empty() {
        return Err(Error::InvalidPath("请先选择需要整理的文件。".into()));
    }
    let indexed: HashMap<_, _> = list_active_files(db)?
        .into_iter()
        .map(|f| (f.path, (f.id, f.content_hash)))
        .collect();
    let mut plan = Plan {
        steps: Vec::new(),
        sources: Vec::new(),
    };
    let mut used = HashSet::new();
    let mut targets = HashSet::new();
    let mut dirs = HashSet::new();
    for Move {
        source,
        destination,
        base_hash,
    } in moves
    {
        let dest = destination.as_str();
        let kind = classify_file(&destination, &manifest.groups);
        let allowed = matches!(
            kind,
            FileKind::Manuscript | FileKind::Outline | FileKind::Entry
        ) || under(dest, &manifest.groups.materials);
        if !eligible(&source, manifest)
            || !visible(dest)
            || !allowed
            || source.as_str().rsplit('/').next() != dest.rsplit('/').next()
            || !used.insert(comparison_key(source.as_str()))
        {
            return Err(Error::InvalidPath("只能将分区外的旧文档按原文件名移入正文、大纲、设定或资料。非 Markdown 文件只能移入资料。".into()));
        }
        let Some((id, hash)) = indexed.get(&source) else {
            return Err(Error::Conflict(source.to_string()));
        };
        if hash != &base_hash {
            return Err(Error::Conflict(source.to_string()));
        }
        let key = comparison_key(dest);
        if !targets.insert(key.clone())
            || dirs.contains(&key)
            || root.exists_exact_case(&destination)?
        {
            return Err(Error::AlreadyExists);
        }
        for (idx, _) in dest.match_indices('/') {
            let prefix = &dest[..idx];
            let key = comparison_key(prefix);
            if targets.contains(&key) {
                return Err(Error::AlreadyExists);
            }
            if dirs.insert(key) {
                let path = WorkPath::new(prefix)?;
                if !root.exists_exact_case(&path)? {
                    plan.steps.push(PlannedStep::CreateDir { path });
                }
            }
        }
        plan.sources
            .push((id.clone(), source.clone(), base_hash.clone()));
        plan.steps.push(PlannedStep::RenameFileChecked {
            src_path: source,
            dst_path: destination,
            base_hash,
        });
    }
    Ok(plan)
}

impl Plan {
    pub fn snapshot_and_execute<E: From<Error>>(
        self,
        root: &WorkRoot,
        db: &WorkDb,
        manifest: &Manifest,
        mut snapshot: impl FnMut(&str, &[u8], &str) -> std::result::Result<(), E>,
    ) -> std::result::Result<(), E> {
        for (id, source, base) in &self.sources {
            let bytes = root.read(source)?;
            if blake3::hash(&bytes).to_hex().as_str() != base {
                return Err(Error::Conflict(source.to_string()).into());
            }
            snapshot(id, &bytes, base)?;
        }
        execute_op(
            root,
            db,
            OpPlan {
                kind: OpKind::Move,
                detail: None,
                steps: self.steps,
            },
        )?;
        scan_work(root, db, manifest)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_indexed_old_manuscript_to_end_without_exposing_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = WorkRoot::new(dir.path()).unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let manifest = Manifest::new(
            "旧稿".into(),
            Manifest::new_id(),
            crate::work::current_utc().unwrap(),
            vec![],
        )
        .unwrap();
        let manuscript = WorkPath::new("随笔.md").unwrap();
        let original = format!("{}结尾", "一行\n".repeat(15000));
        root.write(&manuscript, original.as_bytes()).unwrap();
        root.write(&WorkPath::new("空白.txt").unwrap(), b"")
            .unwrap();
        root.write(&WorkPath::new("扫描件.pdf").unwrap(), b"invalid pdf")
            .unwrap();
        scan_work(&root, &db, &manifest).unwrap();
        let candidates = inventory(&db, &manifest).unwrap();
        assert_eq!(candidates.len(), 3);
        let read = |path: &WorkPath, hash: &str| read_document(&root, &db, &manifest, path, hash);
        for file in &candidates {
            let doc = read(&file.path, &file.base_hash).unwrap();
            if file.path == manuscript {
                assert_eq!(doc.text, original);
                assert!(doc.warning.is_none());
            } else {
                assert!(doc.text.is_empty() && doc.warning.is_some());
            }
        }
        let hash = blake3::hash(original.as_bytes()).to_hex();
        assert!(WorkPath::new(".zembla/私稿.md").is_err());
        for name in [
            "正文/私稿.md",
            ".hidden/私稿.md",
            "node_modules/a.md",
            "密钥.key",
        ] {
            assert!(matches!(
                read(&WorkPath::new(name).unwrap(), &hash),
                Err(Error::InvalidPath(_))
            ));
        }
        assert!(matches!(
            read(&manuscript, "wrong"),
            Err(Error::Conflict(_))
        ));
        root.write(&manuscript, b"external change").unwrap();
        assert!(matches!(read(&manuscript, &hash), Err(Error::Conflict(_))));
    }
}
