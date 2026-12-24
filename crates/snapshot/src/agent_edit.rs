use crate::{Error, Result, SnapshotSource, create_snapshot, load_snapshot_bytes};
use zembla_core::{path::WorkPath, work::Manifest};
use zembla_storage::{
    agent,
    db::WorkDb,
    encoding::detect_text,
    file_io::{SaveFileOutcome, normalize_to_lf, save_file},
    snapshots::get_snapshot_row,
    work_fs::WorkRoot,
};

/// 仅在作者确认完整清单后执行。先完成所有快照，随后按日志移动。
pub fn apply_organization(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    moves: Vec<agent::organize::Move>,
) -> Result<()> {
    agent::organize::prepare(root, db, manifest, moves)?.snapshot_and_execute(
        root,
        db,
        manifest,
        |id, bytes, base| {
            create_snapshot(db, id, bytes, SnapshotSource::Agent, None, Some(base))?;
            Ok(())
        },
    )
}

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

/// 按当前助手所在区域校验越界后写盘并记录 Agent 快照。
pub fn apply_agent_edit_in_area(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: agent::conversations::Area,
    path: &WorkPath,
    base: &str,
    next: &str,
) -> Result<SaveFileOutcome> {
    let original = agent::verify_edit_in_area(root, manifest, area, path, base, next)?;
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

/// 用户确认重命名或移动之后调用。改名前记录源文件快照，并在级联改写双链时自动备份受影响文件。
pub fn apply_agent_rename_in_area(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: agent::conversations::Area,
    path: &WorkPath,
    destination: &WorkPath,
    base: &str,
) -> Result<WorkPath> {
    let preview = agent::verify_rename_or_move(root, db, manifest, area, path, destination, base)?;
    let file_id = agent::document_id(root, db, manifest, path)?;
    create_snapshot(
        db,
        &file_id,
        &preview.doc.bytes,
        SnapshotSource::Agent,
        None,
        Some(base),
    )?;
    Ok(agent::rename_or_move_in_area(
        root,
        db,
        manifest,
        area,
        path,
        destination,
        base,
    )?)
}

/// 校验按区域恢复到历史快照的合法性，返回（当前磁盘文稿, 目标快照 LF 文本）。
pub fn verify_restore_in_area(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: agent::conversations::Area,
    path: &WorkPath,
    snapshot_id: &str,
    base: &str,
) -> Result<(agent::Document, String)> {
    let trimmed_id = snapshot_id.trim();
    if trimmed_id.is_empty() {
        return Err(Error::NotFound("快照标识不能为空。".into()));
    }
    agent::require_area_document(manifest, area, path).map_err(Error::Storage)?;
    let current = agent::read_markdown_full(root, manifest, path).map_err(Error::Storage)?;
    if current.read_only {
        return Err(Error::Storage(zembla_storage::Error::InvalidPath(
            "当前文稿需要先转换为 UTF-8。".into(),
        )));
    }
    if current.hash != base {
        return Err(Error::Conflict(
            "磁盘内容已变化，请重新读取当前文稿后再试。".into(),
        ));
    }

    let file_id = agent::document_id(root, db, manifest, path).map_err(Error::Storage)?;
    let Some(row) = get_snapshot_row(db, trimmed_id)? else {
        return Err(Error::NotFound("找不到对应的历史快照。".into()));
    };
    if row.file_id != file_id {
        return Err(Error::Conflict("所选快照不属于当前文稿。".into()));
    }

    let bytes = load_snapshot_bytes(db, trimmed_id)?;
    let detected = detect_text(&bytes);
    let restored = detected
        .text
        .ok_or_else(|| Error::Corrupt("该快照不是可恢复的 UTF-8 文本格式。".into()))?;
    if detected.read_only {
        return Err(Error::Corrupt(
            "该快照包含只读编码内容，无法直接恢复覆盖当前稿件。".into(),
        ));
    }
    Ok((current, normalize_to_lf(&restored)))
}

/// 用户确认恢复到指定历史快照之后调用。写入前会先用 `SnapshotSource::Restore` 保留恢复前现状。
pub fn apply_agent_restore_in_area(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: agent::conversations::Area,
    path: &WorkPath,
    snapshot_id: &str,
    base: &str,
) -> Result<SaveFileOutcome> {
    let (original, restored_text) =
        verify_restore_in_area(root, db, manifest, area, path, snapshot_id, base)?;
    let file_id = agent::document_id(root, db, manifest, path).map_err(Error::Storage)?;
    let label = format!("恢复至快照 {snapshot_id}");
    create_snapshot(
        db,
        &file_id,
        &original.bytes,
        SnapshotSource::Restore,
        Some(&label),
        Some(base),
    )?;
    Ok(save_file(root, db, manifest, path, &restored_text, base)?)
}

/// 用户确认移入回收站之后调用。回收前保留原始字节快照。
pub fn apply_agent_trash(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: agent::conversations::Area,
    path: &WorkPath,
    base: &str,
) -> Result<()> {
    let original = agent::verify_trash(root, manifest, area, path, base)?;
    let file_id = agent::document_id(root, db, manifest, path)?;
    create_snapshot(
        db,
        &file_id,
        &original.bytes,
        SnapshotSource::Agent,
        None,
        Some(base),
    )?;
    Ok(agent::trash_document_in_area(
        root,
        db,
        manifest,
        area,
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
    fn organizing_an_old_work_checks_all_sources_and_snapshots_before_moving() {
        use zembla_storage::{
            agent::organize::{Move, inventory},
            index::list_active_files,
        };
        let tmp = tempfile::tempdir().unwrap();
        // 模拟旧稿目录，初始没有任何标准分区。
        let root = WorkRoot::new(tmp.path()).unwrap();
        let manifest = Manifest::new(
            "测试".into(),
            Manifest::new_id(),
            zembla_storage::work::current_utc().unwrap(),
            vec![],
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let path = |s: &str| WorkPath::new(s).unwrap();
        root.create_dir(&path("第一卷")).unwrap();
        let first = path("第一卷/旧稿.md");
        let second = path("备忘.txt");
        let original = b"\xEF\xBB\xBFprivate\r\n";
        root.write(&first, original).unwrap();
        root.write(&second, b"notes").unwrap();
        root.write(&path("密钥.key"), b"not a document").unwrap();
        scan_work(&root, &db, &manifest).unwrap();
        let inventory_before = inventory(&db, &manifest).unwrap();
        assert_eq!(inventory_before.len(), 2);
        assert!(agent::read_markdown(&root, &manifest, &first).is_err());
        assert!(
            !serde_json::to_string(&inventory_before)
                .unwrap()
                .contains("private")
        );
        let id = list_active_files(&db)
            .unwrap()
            .into_iter()
            .find(|f| f.path == first)
            .unwrap()
            .id;
        let item = |source: &WorkPath, dest: &str| Move {
            source: source.clone(),
            destination: path(dest),
            base_hash: inventory_before
                .iter()
                .find(|f| &f.path == source)
                .unwrap()
                .base_hash
                .clone(),
        };
        let destination = "正文/第一卷/旧稿.md";
        let moves = || vec![item(&first, destination), item(&second, "资料/备忘.txt")];
        root.write(&second, b"external change").unwrap();
        assert!(apply_organization(&root, &db, &manifest, moves()).is_err());
        assert!(root.exists_exact_case(&first).unwrap());
        assert!(!root.exists_exact_case(&path("正文")).unwrap());
        root.write(&second, b"notes").unwrap();
        apply_organization(&root, &db, &manifest, moves()).unwrap();
        assert_eq!(root.read(&path(destination)).unwrap(), original);
        assert_eq!(root.read(&path("资料/备忘.txt")).unwrap(), b"notes");
        assert!(!root.exists_exact_case(&first).unwrap());
        assert!(inventory(&db, &manifest).unwrap().is_empty());
        let records = list_snapshots(&db, &id).unwrap();
        assert_eq!(load_snapshot_bytes(&db, &records[0].id).unwrap(), original);
        assert_eq!(
            agent::document_id(&root, &db, &manifest, &path(destination)).unwrap(),
            id
        );
        assert!(apply_organization(&root, &db, &manifest, moves()).is_err());
    }

    #[test]
    fn organization_never_overwrites_or_moves_managed_or_private_files() {
        use zembla_storage::agent::organize::{Move, inventory};
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest = zembla_storage::work::read_manifest(&dir).unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let path = |s: &str| WorkPath::new(s).unwrap();
        for name in ["稿.md", "正文/稿.md", ".隐藏.md", "资料/笔记.txt"] {
            root.write(&path(name), b"original").unwrap();
        }
        scan_work(&root, &db, &manifest).unwrap();
        let candidates = inventory(&db, &manifest).unwrap();
        assert_eq!(candidates.len(), 1);
        for (src, dst) in [
            ("稿.md", "正文/稿.md"),
            ("正文/稿.md", "大纲/稿.md"),
            (".隐藏.md", "正文/.隐藏.md"),
            ("稿.md", "其它/稿.md"),
            ("稿.md", "正文/替换名.md"),
        ] {
            let change = Move {
                source: path(src),
                destination: path(dst),
                base_hash: candidates[0].base_hash.clone(),
            };
            assert!(apply_organization(&root, &db, &manifest, vec![change]).is_err());
            assert_eq!(root.read(&path(src)).unwrap(), b"original");
        }
        assert_eq!(root.read(&path("正文/稿.md")).unwrap(), b"original");
    }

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
        assert!(
            apply_agent_trash(
                &root,
                &db,
                &manifest,
                agent::conversations::Area::Manuscript,
                &path,
                &old_hash
            )
            .is_err()
        );
        assert_eq!(root.read(&path).unwrap(), current);
        let file_id = agent::document_id(&root, &db, &manifest, &path).unwrap();
        let hash = agent::read_markdown(&root, &manifest, &path).unwrap().hash;
        apply_agent_trash(
            &root,
            &db,
            &manifest,
            agent::conversations::Area::Manuscript,
            &path,
            &hash,
        )
        .unwrap();
        assert!(!root.exists_exact_case(&path).unwrap());
        let records = list_snapshots(&db, &file_id).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].source, SnapshotSource::Agent);
        assert_eq!(load_snapshot_bytes(&db, &records[0].id).unwrap(), current);
    }

    #[test]
    fn scoped_delete_moves_each_writable_document_to_recycle_with_exact_snapshot() {
        use agent::conversations::Area;
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "多区回收测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let original = b"\xEF\xBB\xBFfirst\r\n";
        for (area, name) in [
            (Area::Outline, "大纲/旧案.md"),
            (Area::Entry, "设定/旧人物.md"),
            (Area::Material, "资料/旧笔记.md"),
            (Area::Guide, "指南/大纲/旧专项/SKILL.md"),
            (Area::Board, "工作台/旧视图.forge.json"),
        ] {
            let path = WorkPath::new(name).unwrap();
            root.create_dir_all(&WorkPath::new(name.rsplit_once('/').unwrap().0).unwrap())
                .unwrap();
            root.write(&path, original).unwrap();
            let file_id = agent::document_id(&root, &db, &manifest, &path).unwrap();
            let base = agent::verify_trash(
                &root,
                &manifest,
                area,
                &path,
                &blake3::hash(original).to_hex(),
            )
            .unwrap()
            .hash;
            assert!(
                apply_agent_trash(&root, &db, &manifest, Area::Preference, &path, &base).is_err()
            );
            apply_agent_trash(&root, &db, &manifest, area, &path, &base).unwrap();
            assert!(!root.exists_exact_case(&path).unwrap());
            assert!(
                !zembla_storage::index::list_active_files(&db)
                    .unwrap()
                    .iter()
                    .any(|f| f.path == path)
            );
            let records = list_snapshots(&db, &file_id).unwrap();
            assert_eq!(records.len(), 1);
            assert_eq!(load_snapshot_bytes(&db, &records[0].id).unwrap(), original);
        }
    }

    #[test]
    fn snapshots_before_area_edit_and_rename_with_link_cascade() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "跨区快照", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let entry_path = WorkPath::new("设定/林晚.md").unwrap();
        let ms_path = WorkPath::new("正文/开篇.md").unwrap();
        agent::create_document_in_area(
            &root,
            &db,
            &manifest,
            agent::conversations::Area::Entry,
            &entry_path,
            "---\ntitle: 林晚\n---\n初稿设定。\n",
        )
        .unwrap();
        agent::create_document_in_area(
            &root,
            &db,
            &manifest,
            agent::conversations::Area::Manuscript,
            &ms_path,
            "见[[林晚]]。\n",
        )
        .unwrap();
        scan_work(&root, &db, &manifest).unwrap();

        let entry_doc = agent::read_markdown_full(&root, &manifest, &entry_path).unwrap();
        assert!(
            apply_agent_edit_in_area(
                &root,
                &db,
                &manifest,
                agent::conversations::Area::Outline,
                &entry_path,
                &entry_doc.hash,
                "越权修改\n",
            )
            .is_err()
        );

        let edited = apply_agent_edit_in_area(
            &root,
            &db,
            &manifest,
            agent::conversations::Area::Entry,
            &entry_path,
            &entry_doc.hash,
            "更新设定。\n",
        )
        .unwrap();
        assert_eq!(list_snapshots(&db, &edited.file_id).unwrap().len(), 1);

        let renamed = WorkPath::new("设定/林晓.md").unwrap();
        apply_agent_rename_in_area(
            &root,
            &db,
            &manifest,
            agent::conversations::Area::Entry,
            &entry_path,
            &renamed,
            &edited.new_hash,
        )
        .unwrap();
        assert!(!root.exists_exact_case(&entry_path).unwrap());
        assert!(root.exists_exact_case(&renamed).unwrap());
        assert_eq!(
            String::from_utf8(root.read(&ms_path).unwrap()).unwrap(),
            "见[[林晓]]。\n"
        );
        let ms_id = agent::document_id(&root, &db, &manifest, &renamed).unwrap();
        assert!(list_snapshots(&db, &ms_id).unwrap().len() >= 2);
    }

    #[test]
    fn restores_snapshot_in_area_with_pre_restore_backup_and_rejects_mismatch() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "恢复测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let ms_path = WorkPath::new("正文/第一章.md").unwrap();
        let other_path = WorkPath::new("正文/第二章.md").unwrap();
        root.write(&ms_path, b"v1 content\n").unwrap();
        root.write(&other_path, b"other chapter\n").unwrap();
        scan_work(&root, &db, &manifest).unwrap();

        let ms_id = agent::document_id(&root, &db, &manifest, &ms_path).unwrap();
        let other_id = agent::document_id(&root, &db, &manifest, &other_path).unwrap();
        let snap_v1 = create_snapshot(
            &db,
            &ms_id,
            b"v1 content\n",
            SnapshotSource::Manual,
            Some("v1"),
            None,
        )
        .unwrap()
        .unwrap();
        let snap_other = create_snapshot(
            &db,
            &other_id,
            b"other chapter\n",
            SnapshotSource::Manual,
            None,
            None,
        )
        .unwrap()
        .unwrap();

        let v1_doc = agent::read_markdown_full(&root, &manifest, &ms_path).unwrap();
        apply_agent_edit_in_area(
            &root,
            &db,
            &manifest,
            agent::conversations::Area::Manuscript,
            &ms_path,
            &v1_doc.hash,
            "v2 modified\n",
        )
        .unwrap();
        let v2_doc = agent::read_markdown_full(&root, &manifest, &ms_path).unwrap();

        // 跨区禁止恢复、跨文件快照禁止恢复、过期哈希禁止恢复。
        assert!(
            verify_restore_in_area(
                &root,
                &db,
                &manifest,
                agent::conversations::Area::Outline,
                &ms_path,
                &snap_v1.id,
                &v2_doc.hash,
            )
            .is_err()
        );
        assert!(
            verify_restore_in_area(
                &root,
                &db,
                &manifest,
                agent::conversations::Area::Manuscript,
                &ms_path,
                &snap_other.id,
                &v2_doc.hash,
            )
            .is_err()
        );
        assert!(
            apply_agent_restore_in_area(
                &root,
                &db,
                &manifest,
                agent::conversations::Area::Manuscript,
                &ms_path,
                &snap_v1.id,
                &v1_doc.hash,
            )
            .is_err()
        );

        let restored = apply_agent_restore_in_area(
            &root,
            &db,
            &manifest,
            agent::conversations::Area::Manuscript,
            &ms_path,
            &snap_v1.id,
            &v2_doc.hash,
        )
        .unwrap();
        assert_eq!(restored.new_hash, v1_doc.hash);
        assert_eq!(root.read(&ms_path).unwrap(), b"v1 content\n");

        let history = list_snapshots(&db, &ms_id).unwrap();
        assert!(
            history
                .iter()
                .any(|item| item.source == SnapshotSource::Restore)
        );
    }
}
