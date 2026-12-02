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
}
