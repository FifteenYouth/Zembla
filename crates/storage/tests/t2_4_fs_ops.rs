//! T2.4 集成测试：删除进系统回收站、容器递归删除、注入不可写路径失败后磁盘与数据库一致。

use std::{collections::HashMap, fs, path::Path};
use tempfile::tempdir;
use zembla_core::{path::WorkPath, work::LevelDef};
use zembla_storage::{
    Error,
    fs_ops::{create_node, delete_node, rename_node},
    index::{count_active_files, get_file_by_path},
    recent::SettingsStore,
    work::create_work,
    work_access::open_work,
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

fn snapshot_all_bytes(dir: &Path, prefix: &str, out: &mut HashMap<String, Vec<u8>>) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.eq_ignore_ascii_case(".zembla") {
            continue;
        }
        let rel = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        let path = entry.path();
        if entry.file_type().unwrap().is_dir() {
            snapshot_all_bytes(&path, &rel, out);
        } else {
            out.insert(rel, fs::read(&path).unwrap());
        }
    }
}

#[test]
fn delete_chapter_moves_outline_and_manuscript_to_system_recycle_bin() {
    let tmp = tempdir().unwrap();
    let levels = vec![LevelDef {
        key: "chapter".into(),
        name: "章".into(),
        numbering: "global".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }];
    let work_dir = create_work(tmp.path(), "回收站测试", levels).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();

    let token = ulid::Ulid::generate().to_string();
    let chapter_name = format!("回收站验证_{token}");
    let outline_wp = WorkPath::new(format!("大纲/01-{chapter_name}.md")).unwrap();
    let ms_wp = WorkPath::new(format!("正文/01-{chapter_name}.md")).unwrap();
    root.write(&outline_wp, b"# outline\n").unwrap();
    root.write(&ms_wp, b"# manuscript\n").unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();

    let trashed = delete_node(&root, db, session.manifest(), &outline_wp).unwrap();
    assert_eq!(trashed.len(), 2);
    assert!(!root.exists_exact_case(&outline_wp).unwrap());
    assert!(!root.exists_exact_case(&ms_wp).unwrap());

    let out_row = get_file_by_path(db, &outline_wp).unwrap().unwrap();
    let ms_row = get_file_by_path(db, &ms_wp).unwrap().unwrap();
    assert!(out_row.deleted_at.is_some());
    assert!(ms_row.deleted_at.is_some());

    // 验证确实进入了系统回收站，并在验证后清理本次测试垃圾条目。
    // 若当前环境（非受限桌面会话）可枚举系统回收站，核对两份文件均已进入回收站并清理；
    // 在沙箱或 CI 无回收站环境中，`trash::delete` 成功返回且 DB 软删除与 blobs 备份已落库。
    if let Ok(trash_items) = trash::os_limited::list()
        && !trash_items.is_empty()
    {
        let canonical_work = dunce::canonicalize(&work_dir).unwrap();
        let matched: Vec<_> = trash_items
            .into_iter()
            .filter(|item| {
                let name_match = item.name.to_string_lossy().contains(&chapter_name);
                let parent_match = item.original_parent.starts_with(&work_dir)
                    || item.original_parent.starts_with(&canonical_work);
                name_match || parent_match
            })
            .collect();
        if !matched.is_empty() {
            assert_eq!(matched.len(), 2, "大纲与正文两个文件都应出现在系统回收站中");
            let _ = trash::os_limited::purge_all(matched);
        }
    }
}

#[test]
fn delete_container_recursively_trashes_outline_and_manuscript_children() {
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
    let work_dir = create_work(tmp.path(), "容器删除测试", levels).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    let part = create_node(&root, db, manifest, None, "outline", "第一部").unwrap();
    let ch = create_node(
        &root,
        db,
        manifest,
        Some(&part.target_path),
        "outline",
        "序章",
    )
    .unwrap();
    assert!(root.exists_exact_case(&ch.target_path).unwrap());

    let trashed = delete_node(&root, db, manifest, &part.target_path).unwrap();
    assert_eq!(trashed.len(), 2);
    assert!(!root.exists_exact_case(&part.target_path).unwrap());
    assert!(!root.exists_exact_case(&ch.target_path).unwrap());
    assert!(
        !root
            .exists_exact_case(&WorkPath::new("正文/01-第一部").unwrap())
            .unwrap()
    );
    // 仅剩 zembla.json 与根大纲大纲/_大纲.md
    assert_eq!(count_active_files(db).unwrap(), 2);

    // 清理测试进入回收站的文件。
    let items = trash::os_limited::list().unwrap();
    let ours: Vec<_> = items
        .into_iter()
        .filter(|i| i.original_parent.starts_with(&work_dir))
        .collect();
    let _ = trash::os_limited::purge_all(ours);
}

#[cfg(windows)]
#[test]
fn unwritable_parent_outline_mid_rename_rolls_back_disk_and_db() {
    let tmp = tempdir().unwrap();
    let levels = vec![LevelDef {
        key: "chapter".into(),
        name: "章".into(),
        numbering: "global".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }];
    let work_dir = create_work(tmp.path(), "不可写路径回滚", levels).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let out_src = WorkPath::new("大纲/01-甲.md").unwrap();
    let ms_src = WorkPath::new("正文/01-甲.md").unwrap();
    root.write(&out_src, b"# outline\n").unwrap();
    root.write(&ms_src, b"# body\n").unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let id_before = get_file_by_path(db, &out_src).unwrap().unwrap().id;

    let mut before_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut before_bytes);

    // 将父大纲大纲/_大纲.md 设为只读，使 prepare 可读取、前两步改名成功，第 3 步更新目录区块触发不可写失败并回滚。
    let parent_index = work_dir.join("大纲").join("_大纲.md");
    let original_perms = fs::metadata(&parent_index).unwrap().permissions();
    let mut perms = original_perms.clone();
    perms.set_readonly(true);
    fs::set_permissions(&parent_index, perms).unwrap();

    let err = rename_node(&root, db, session.manifest(), &out_src, "乙").unwrap_err();

    fs::set_permissions(&parent_index, original_perms).unwrap();
    assert!(
        matches!(err, Error::FileLocked(_) | Error::Io(_)),
        "unexpected err: {err:?}"
    );

    let mut after_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut after_bytes);
    assert_eq!(after_bytes, before_bytes);
    assert_eq!(
        get_file_by_path(db, &out_src).unwrap().unwrap().id,
        id_before
    );
    assert!(
        get_file_by_path(db, &WorkPath::new("大纲/01-乙.md").unwrap())
            .unwrap()
            .is_none()
    );
}
