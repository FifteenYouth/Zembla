use crate::{Result, SnapshotSource, create_snapshot};
use zembla_core::{path::WorkPath, work::Manifest};
use zembla_storage::{
    agent,
    db::WorkDb,
    file_io::{SaveFileOutcome, save_file},
    work_fs::WorkRoot,
};

/// 用户确认之后调用。保存入口会在写入前再次校验基准哈希。
pub fn apply_agent_edit(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
    base: &str,
    next: &str,
) -> Result<SaveFileOutcome> {
    let original = agent::verify_edit(root, manifest, path, base, next)?;
    let file_id = agent::document_id(root, db, manifest, path)?;
    create_snapshot(
        db,
        &file_id,
        &original.bytes,
        SnapshotSource::Agent,
        None,
        Some(base),
    )?;
    Ok(save_file(root, db, manifest, path, next, base)?)
}

/// 用户确认移入回收站之后调用。回收前保留原始字节快照。
pub fn apply_agent_trash(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
    base: &str,
) -> Result<()> {
    let original = agent::verify_trash(root, manifest, path, base)?;
    let file_id = agent::document_id(root, db, manifest, path)?;
    create_snapshot(
        db,
        &file_id,
        &original.bytes,
        SnapshotSource::Agent,
        None,
        Some(base),
    )?;
    Ok(agent::trash_manuscript(
        root,
        db,
        manifest,
        path,
        original.bytes,
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{list_snapshots, load_snapshot_bytes};
    use zembla_storage::{index::scan_work, work::create_work};

    #[test]
    fn rejects_stale_approval_and_preserves_pre_write_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "Harness", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let path = WorkPath::new("正文/稿件.md").unwrap();
        let before = b"\xEF\xBB\xBFbefore\r\n";
        root.write(&path, before).unwrap();
        scan_work(&root, &db, &manifest).unwrap();
        let base = agent::read_markdown(&root, &manifest, &path).unwrap().hash;
        assert!(apply_agent_edit(&root, &db, &manifest, &path, "stale", "after\n").is_err());
        assert_eq!(root.read(&path).unwrap(), before);
        let outcome = apply_agent_edit(&root, &db, &manifest, &path, &base, "after\n").unwrap();
        assert_eq!(root.read(&path).unwrap(), b"\xEF\xBB\xBFafter\r\n");
        let records = list_snapshots(&db, &outcome.file_id).unwrap();
        assert_eq!(records[0].source, SnapshotSource::Agent);
        assert_eq!(load_snapshot_bytes(&db, &records[0].id).unwrap(), before);
    }

    #[test]
    fn confirmed_trash_rejects_stale_hash_and_keeps_a_recoverable_snapshot() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "回收测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let path = WorkPath::new("正文/原稿.md").unwrap();
        root.write(&path, b"first\n").unwrap();
        let old_hash = agent::read_markdown(&root, &manifest, &path).unwrap().hash;
        let current = b"\xEF\xBB\xBFcurrent\r\n";
        root.write(&path, current).unwrap();
        assert!(apply_agent_trash(&root, &db, &manifest, &path, &old_hash).is_err());
        assert_eq!(root.read(&path).unwrap(), current);
        let file_id = agent::document_id(&root, &db, &manifest, &path).unwrap();
        let hash = agent::read_markdown(&root, &manifest, &path).unwrap().hash;
        apply_agent_trash(&root, &db, &manifest, &path, &hash).unwrap();
        assert!(!root.exists_exact_case(&path).unwrap());
        let records = list_snapshots(&db, &file_id).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].source, SnapshotSource::Agent);
        assert_eq!(load_snapshot_bytes(&db, &records[0].id).unwrap(), current);
    }
}
