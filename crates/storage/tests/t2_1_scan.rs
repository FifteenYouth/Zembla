//! T2.1 验收集成测试：基于 `fixtures/示例作品/` 验证打开作品、全量扫描建表及删库重建。

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
use zembla_core::work::FileKind;
use zembla_storage::{
    index::{count_active_files, get_file_by_path, list_active_files, scan_work},
    recent::SettingsStore,
    work_access::open_work,
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/示例作品")
        .canonicalize()
        .unwrap()
}

fn copy_dir_recursive(src: &Path, dst: &Path) {
    fs::create_dir_all(dst).unwrap();
    for entry in fs::read_dir(src).unwrap() {
        let entry = entry.unwrap();
        if entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case(".zembla")
        {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir_recursive(&src_path, &dst_path);
        } else {
            fs::copy(&src_path, &dst_path).unwrap();
        }
    }
}

fn count_disk_files(dir: &Path) -> usize {
    let mut count = 0;
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.eq_ignore_ascii_case(".zembla") {
            continue;
        }
        let path = entry.path();
        if entry.file_type().unwrap().is_dir() {
            count += count_disk_files(&path);
        } else {
            count += 1;
        }
    }
    count
}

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
fn opening_sample_work_scans_exact_file_count_and_recovers_after_db_deletion() {
    let tmp = tempfile::tempdir().unwrap();
    let work_dir = tmp.path().join("示例作品拷贝");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let mut original_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut original_bytes);
    let actual_file_count = count_disk_files(&work_dir);
    assert_eq!(actual_file_count, 45);

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();

    let first_ids: HashMap<String, String>;
    {
        let session = manager.active().unwrap();
        let db = session.db();
        assert_eq!(count_active_files(db).unwrap(), actual_file_count);

        let files = list_active_files(db).unwrap();
        assert_eq!(files.len(), actual_file_count);

        let mut kinds: HashMap<FileKind, usize> = HashMap::new();
        for f in &files {
            *kinds.entry(f.kind).or_default() += 1;
        }
        assert_eq!(kinds.get(&FileKind::Outline).copied(), Some(19));
        assert_eq!(kinds.get(&FileKind::Manuscript).copied(), Some(9));
        assert_eq!(kinds.get(&FileKind::Entry).copied(), Some(8));
        assert_eq!(kinds.get(&FileKind::Material).copied(), Some(6));
        assert_eq!(kinds.get(&FileKind::Guide).copied(), Some(1));
        assert_eq!(kinds.get(&FileKind::Board).copied(), Some(1));
        assert_eq!(kinds.get(&FileKind::Other).copied(), Some(1));

        first_ids = files
            .into_iter()
            .map(|f| (f.path.as_str().to_owned(), f.id))
            .collect();
        let unique_ids: HashSet<&String> = first_ids.values().collect();
        assert_eq!(unique_ids.len(), actual_file_count);
    }

    // 删掉 project.db（含 WAL/SHM）再打开：作品字节完全完好，且 ID 全部重新分配。
    manager.close();
    let private_dir = work_dir.join(".zembla");
    for suffix in ["project.db", "project.db-wal", "project.db-shm"] {
        let p = private_dir.join(suffix);
        if p.exists() {
            fs::remove_file(p).unwrap();
        }
    }

    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    assert_eq!(count_active_files(db).unwrap(), actual_file_count);

    let second_files = list_active_files(db).unwrap();
    for f in &second_files {
        let old_id = &first_ids[f.path.as_str()];
        assert_ne!(&f.id, old_id, "删除数据库重建后应重新分配 ID：{}", f.path);
    }

    let mut after_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut after_bytes);
    assert_eq!(
        after_bytes, original_bytes,
        "打开与重建数据库不得改动任何作品文件"
    );
}

#[test]
fn rescan_preserves_ids_detects_changes_and_ignores_temp_system_and_links() {
    let tmp = tempfile::tempdir().unwrap();
    let work_dir = tmp.path().join("测试作品");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("秘密.md"), b"secret").unwrap();

    // 放入应被忽略的系统/临时文件，以及目录链接（Windows junction / Unix symlink）
    fs::write(work_dir.join("desktop.ini"), b"[.ShellClassInfo]").unwrap();
    fs::write(work_dir.join("Thumbs.db"), b"thumb").unwrap();
    fs::write(work_dir.join("大纲/.test.123.tmp"), b"temp").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), work_dir.join("资料").join("外链")).unwrap();
    #[cfg(windows)]
    {
        let out = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(work_dir.join("资料").join("外链"))
            .arg(outside.path())
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "mklink 失败：{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();

    let chapter_path =
        zembla_core::path::WorkPath::new("正文/01-初入雨城/01-抵达之前/01-抵达.md").unwrap();
    let deleted_path = zembla_core::path::WorkPath::new("资料/笔记/雨城气候笔记.md").unwrap();

    let chapter_id_before;
    let chapter_hash_before;
    {
        let session = manager.active().unwrap();
        let db = session.db();
        assert_eq!(count_active_files(db).unwrap(), 45);
        let chapter = get_file_by_path(db, &chapter_path).unwrap().unwrap();
        chapter_id_before = chapter.id;
        chapter_hash_before = chapter.content_hash;
    }

    // 修改一章、删除一个笔记、新增一个设定，再次扫描
    fs::write(
        work_dir
            .join("正文")
            .join("01-初入雨城")
            .join("01-抵达之前")
            .join("01-抵达.md"),
        b"changed content\n",
    )
    .unwrap();
    fs::remove_file(work_dir.join("资料").join("笔记").join("雨城气候笔记.md")).unwrap();
    fs::write(
        work_dir.join("设定").join("人物").join("新角色.md"),
        "# 新角色\n",
    )
    .unwrap();

    let work_root = WorkRoot::new(&work_dir).unwrap();
    let session = manager.active().unwrap();
    let report = scan_work(&work_root, session.db(), session.manifest()).unwrap();
    assert_eq!(report.total_active, 45);
    assert_eq!(report.inserted, 1);
    assert_eq!(report.updated, 1);
    assert_eq!(report.deleted, 1);
    assert_eq!(report.skipped_links, 1);
    assert_eq!(count_active_files(session.db()).unwrap(), 45);

    let chapter_after = get_file_by_path(session.db(), &chapter_path)
        .unwrap()
        .unwrap();
    assert_eq!(chapter_after.id, chapter_id_before);
    assert_ne!(chapter_after.content_hash, chapter_hash_before);

    let deleted_row = get_file_by_path(session.db(), &deleted_path)
        .unwrap()
        .unwrap();
    assert!(deleted_row.deleted_at.is_some());
}
