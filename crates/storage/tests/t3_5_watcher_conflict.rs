//! T3.5 集成测试：文件监听、自身写入过滤、忽略规则、外部改名保 ID 与外部修改冲突三选项。

use std::{
    fs,
    sync::{Arc, Mutex, mpsc},
    time::Duration,
};
use tempfile::tempdir;
use zembla_core::{path::WorkPath, work::LevelDef};
use zembla_storage::{
    file_io::{ConflictResolution, open_file, resolve_file_conflict, save_file},
    index::get_file_by_path,
    recent::SettingsStore,
    snapshots::list_snapshots_for_file,
    watcher::{FsChangeKind, FsWatchEvent, WorkWatcher},
    work::create_work,
    work_access::open_work,
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

fn chapter_levels() -> Vec<LevelDef> {
    vec![LevelDef {
        key: "chapter".into(),
        name: "章".into(),
        numbering: "global".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }]
}

#[test]
fn watcher_filters_self_writes_and_reports_external_edits() {
    let tmp = tempdir().unwrap();
    let work_dir = create_work(tmp.path(), "监听测试作品", chapter_levels()).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let ch_wp = WorkPath::new("正文/01-雨夜.md").unwrap();
    root.write(&ch_wp, "初始内容\n".as_bytes()).unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = Arc::clone(session.db());
    let manifest_arc = Arc::new(Mutex::new(session.manifest().clone()));

    let (tx, rx) = mpsc::channel::<Vec<FsWatchEvent>>();
    let _watcher = WorkWatcher::start(
        work_dir.clone(),
        Arc::clone(&db),
        manifest_arc,
        move |evs| {
            let _ = tx.send(evs);
        },
    )
    .unwrap();

    // 1. 本应用自身保存（经 atomic_write + SelfWriteRegistry）与临时文件不应产生任何外部修改事件。
    let opened = open_file(&root, &db, session.manifest(), &ch_wp).unwrap();
    save_file(
        &root,
        &db,
        session.manifest(),
        &ch_wp,
        "本应用保存的内容\n",
        &opened.base_hash,
    )
    .unwrap();
    fs::write(work_dir.join("正文").join("ignore.tmp"), b"temp").unwrap();
    fs::write(work_dir.join("正文").join("Thumbs.db"), b"thumb").unwrap();

    // 等待超过 300ms 去抖窗口，确认未收到虚假外部事件。
    assert!(
        rx.recv_timeout(Duration::from_millis(700)).is_err(),
        "自身写入与忽略文件不应触发外部变更事件"
    );

    // 2. 模拟外部编辑器直接修改另一份受管文件，应在去抖后收到外部变更事件且同步 DB。
    let ext_wp = WorkPath::new("正文/02-外部.md").unwrap();
    let ext_abs = work_dir.join("正文").join("02-外部.md");
    let ext_bytes = "来自外部编辑器的内容\n".as_bytes();
    fs::write(&ext_abs, ext_bytes).unwrap();

    let mut received = Vec::new();
    let deadline = std::time::Instant::now() + Duration::from_secs(4);
    while std::time::Instant::now() < deadline {
        if let Ok(batch) = rx.recv_timeout(Duration::from_millis(400)) {
            received.extend(batch);
            if received.iter().any(|ev| match ev {
                FsWatchEvent::Changed { path, kind } => {
                    path == ext_wp.as_str()
                        && matches!(kind, FsChangeKind::Created | FsChangeKind::Modified)
                }
                _ => false,
            }) {
                break;
            }
        }
    }

    assert!(
        received.iter().any(|ev| match ev {
            FsWatchEvent::Changed { path, .. } => path == ext_wp.as_str(),
            _ => false,
        }),
        "外部写入应被监听器捕获：{received:?}"
    );

    let indexed = get_file_by_path(&db, &ext_wp).unwrap().unwrap();
    assert_eq!(
        indexed.content_hash,
        blake3::hash(ext_bytes).to_hex().to_string()
    );
}

#[test]
fn conflict_resolution_supports_keep_editor_use_disk_and_keep_both() {
    let tmp = tempdir().unwrap();
    let work_dir = create_work(tmp.path(), "冲突三选项测试", chapter_levels()).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let ch_wp = WorkPath::new("正文/01-雨夜.md").unwrap();
    root.write(&ch_wp, "第一版\n".as_bytes()).unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();
    let ch_abs = work_dir.join("正文").join("01-雨夜.md");

    // 选项 1：保留编辑器内容（覆盖前先为外部磁盘版本建 external 快照）
    let ext_v1 = "外部修改一\n".as_bytes();
    fs::write(&ch_abs, ext_v1).unwrap();
    let keep_editor = resolve_file_conflict(
        &root,
        db,
        manifest,
        &ch_wp,
        "编辑器版本一\n",
        ConflictResolution::KeepEditor,
    )
    .unwrap();
    assert_eq!(keep_editor.saved_copy_path, None);
    assert_eq!(
        keep_editor.opened.content.as_deref(),
        Some("编辑器版本一\n")
    );
    assert_eq!(root.read(&ch_wp).unwrap(), "编辑器版本一\n".as_bytes());
    let snaps1 = list_snapshots_for_file(db, &keep_editor.opened.file_id).unwrap();
    assert!(
        snaps1
            .iter()
            .any(|s| s.blob_hash == blake3::hash(ext_v1).to_hex().to_string()),
        "覆盖前应已快照外部磁盘版本"
    );

    // 选项 2：采用磁盘内容（重载前先为编辑器未保存内容建 external 快照）
    let ext_v2 = "外部修改二\n".as_bytes();
    fs::write(&ch_abs, ext_v2).unwrap();
    let use_disk = resolve_file_conflict(
        &root,
        db,
        manifest,
        &ch_wp,
        "编辑器未保存草稿\n",
        ConflictResolution::UseDisk,
    )
    .unwrap();
    assert_eq!(use_disk.saved_copy_path, None);
    assert_eq!(use_disk.opened.content.as_deref(), Some("外部修改二\n"));
    let snaps2 = list_snapshots_for_file(db, &use_disk.opened.file_id).unwrap();
    assert!(
        snaps2.iter().any(|s| {
            s.blob_hash
                == blake3::hash("编辑器未保存草稿\n".as_bytes())
                    .to_hex()
                    .to_string()
        }),
        "采用磁盘版本前应先快照编辑器未保存内容"
    );

    // 选项 3：两边都保留（磁盘版本另存为 01-雨夜.外部修改.md，编辑器内容写入原文件）
    let ext_v3 = "外部修改三\n".as_bytes();
    fs::write(&ch_abs, ext_v3).unwrap();
    let keep_both = resolve_file_conflict(
        &root,
        db,
        manifest,
        &ch_wp,
        "编辑器版本三\n",
        ConflictResolution::KeepBoth,
    )
    .unwrap();
    let copy_wp = keep_both.saved_copy_path.expect("应生成外部修改副本路径");
    assert_eq!(copy_wp.as_str(), "正文/01-雨夜.外部修改.md");
    assert_eq!(root.read(&copy_wp).unwrap(), ext_v3);
    assert_eq!(root.read(&ch_wp).unwrap(), "编辑器版本三\n".as_bytes());
    assert!(get_file_by_path(db, &copy_wp).unwrap().is_some());

    // 再次触发两边都保留时自动递增后缀，不覆盖既有副本。
    let ext_v4 = "外部修改四\n".as_bytes();
    fs::write(&ch_abs, ext_v4).unwrap();
    let keep_both_2 = resolve_file_conflict(
        &root,
        db,
        manifest,
        &ch_wp,
        "编辑器版本四\n",
        ConflictResolution::KeepBoth,
    )
    .unwrap();
    let copy_wp_2 = keep_both_2.saved_copy_path.unwrap();
    assert_eq!(copy_wp_2.as_str(), "正文/01-雨夜.外部修改-2.md");
    assert_eq!(root.read(&copy_wp_2).unwrap(), ext_v4);
}
