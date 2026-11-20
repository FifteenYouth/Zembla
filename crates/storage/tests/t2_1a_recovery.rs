//! T2.1a 崩溃恢复集成测试：通过真实子进程杀掉模拟改名中途、大小写改名中途、
//! 批量链接更新中途崩溃，验证重新打开作品后磁盘与数据库完全一致。

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use zembla_core::{path::WorkPath, work::LevelDef};
use zembla_storage::{
    index::{count_active_files, get_file_by_path, list_active_files},
    op_log::{
        OpKind, OpPlan, OpStatus, PlannedStep, execute_op_with_hook, list_ops, push_rename_steps,
    },
    recent::SettingsStore,
    work::create_work,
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

fn spawn_and_wait_for_marker(
    test_name: &str,
    work_dir: &Path,
    marker: &Path,
    settings_path: &Path,
) -> std::process::Child {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test_name, "--nocapture"])
        .env("ZEMBLA_CRASH_WORK_DIR", work_dir)
        .env("ZEMBLA_CRASH_MARKER", marker)
        .env("ZEMBLA_CRASH_SETTINGS", settings_path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    let deadline = Instant::now() + Duration::from_secs(20);
    while !marker.exists() {
        if let Some(status) = child.try_wait().unwrap() {
            panic!("子进程过早退出：{status}");
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("等待子进程就绪超时");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    child
}

#[test]
fn child_crash_mid_rename() {
    let Some(work_dir) = std::env::var_os("ZEMBLA_CRASH_WORK_DIR") else {
        return;
    };
    let marker = PathBuf::from(std::env::var_os("ZEMBLA_CRASH_MARKER").unwrap());
    let settings_path = PathBuf::from(std::env::var_os("ZEMBLA_CRASH_SETTINGS").unwrap());
    let settings = SettingsStore::new(settings_path);
    let mut manager = WorkManager::new();
    open_work(&mut manager, Path::new(&work_dir), &settings).unwrap();
    let session = manager.active().unwrap();
    let root = WorkRoot::new(Path::new(&work_dir)).unwrap();

    let outline_src = WorkPath::new("大纲/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap();
    let outline_dst = WorkPath::new("大纲/01-初入雨城/01-抵达之前/03-暴风雨夜.md").unwrap();
    let body_src = WorkPath::new("正文/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap();
    let body_dst = WorkPath::new("正文/01-初入雨城/01-抵达之前/03-暴风雨夜.md").unwrap();
    let parent_outline = WorkPath::new("大纲/01-初入雨城/01-抵达之前/_大纲.md").unwrap();

    let mut steps = Vec::new();
    push_rename_steps(&mut steps, outline_src, outline_dst).unwrap();
    push_rename_steps(&mut steps, body_src, body_dst).unwrap();
    steps.push(PlannedStep::WriteFile {
        path: parent_outline,
        prev_bytes: None,
        next_bytes: b"# changed outline
"
        .to_vec(),
    });

    let _ = execute_op_with_hook(
        &root,
        session.db(),
        OpPlan {
            kind: OpKind::Rename,
            detail: Some("改名测试".into()),
            steps,
        },
        |seq| {
            if seq == 0 {
                fs::write(&marker, b"step0").unwrap();
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                }
            }
        },
    );
}

#[test]
fn killed_mid_rename_recovers_disk_and_db_on_reopen() {
    let tmp = tempfile::tempdir().unwrap();
    let work_dir = tmp.path().join("中文作品_改名恢复");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let mut original_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut original_bytes);

    let settings = SettingsStore::new(tmp.path().join("parent-settings.json"));
    let outline_path = WorkPath::new("大纲/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap();
    let body_path = WorkPath::new("正文/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap();
    let outline_id_before;
    let body_id_before;
    {
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        let db = manager.active().unwrap().db();
        outline_id_before = get_file_by_path(db, &outline_path).unwrap().unwrap().id;
        body_id_before = get_file_by_path(db, &body_path).unwrap().unwrap().id;
    }

    let marker = tmp.path().join("rename.marker");
    let mut child = spawn_and_wait_for_marker(
        "child_crash_mid_rename",
        &work_dir,
        &marker,
        &tmp.path().join("child-settings.json"),
    );
    child.kill().unwrap();
    child.wait().unwrap();

    // 确认在恢复前磁盘确实处于半改名状态。
    assert!(
        work_dir
            .join("大纲/01-初入雨城/01-抵达之前/03-暴风雨夜.md")
            .exists()
    );
    assert!(
        work_dir
            .join("正文/01-初入雨城/01-抵达之前/03-雨夜.md")
            .exists()
    );

    // 重启打开作品：启动恢复应在 scan_work 之前把磁盘与数据库完全还原。
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();

    assert_eq!(count_active_files(db).unwrap(), 45);
    assert_eq!(
        get_file_by_path(db, &outline_path).unwrap().unwrap().id,
        outline_id_before
    );
    assert_eq!(
        get_file_by_path(db, &body_path).unwrap().unwrap().id,
        body_id_before
    );

    let ops = list_ops(db).unwrap();
    assert_eq!(ops.len(), 1);
    assert_eq!(ops[0].kind, OpKind::Rename);
    assert_eq!(ops[0].status, OpStatus::RolledBack);

    let mut after_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut after_bytes);
    assert_eq!(after_bytes, original_bytes);
}

#[test]
fn child_crash_mid_case_only_rename() {
    let Some(work_dir) = std::env::var_os("ZEMBLA_CRASH_WORK_DIR") else {
        return;
    };
    let marker = PathBuf::from(std::env::var_os("ZEMBLA_CRASH_MARKER").unwrap());
    let settings_path = PathBuf::from(std::env::var_os("ZEMBLA_CRASH_SETTINGS").unwrap());
    let settings = SettingsStore::new(settings_path);
    let mut manager = WorkManager::new();
    open_work(&mut manager, Path::new(&work_dir), &settings).unwrap();
    let session = manager.active().unwrap();
    let root = WorkRoot::new(Path::new(&work_dir)).unwrap();

    let src = WorkPath::new("正文/01-draft.md").unwrap();
    let dst = WorkPath::new("正文/01-Draft.md").unwrap();
    let mut steps = Vec::new();
    push_rename_steps(&mut steps, src, dst).unwrap();

    let _ = execute_op_with_hook(
        &root,
        session.db(),
        OpPlan {
            kind: OpKind::Rename,
            detail: Some("大小写改名".into()),
            steps,
        },
        |seq| {
            if seq == 0 {
                fs::write(&marker, b"step0").unwrap();
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                }
            }
        },
    );
}

#[test]
fn killed_mid_case_only_rename_recovers_original_casing() {
    let tmp = tempfile::tempdir().unwrap();
    let levels = vec![LevelDef {
        key: "chapter".into(),
        name: "章".into(),
        numbering: "global".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }];
    let work_dir = create_work(tmp.path(), "大小写恢复", levels).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let src = WorkPath::new("正文/01-draft.md").unwrap();
    root.write(&src, b"keep my exact bytes").unwrap();

    let settings = SettingsStore::new(tmp.path().join("parent-settings.json"));
    let id_before;
    {
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        id_before = get_file_by_path(manager.active().unwrap().db(), &src)
            .unwrap()
            .unwrap()
            .id;
    }

    let marker = tmp.path().join("case.marker");
    let mut child = spawn_and_wait_for_marker(
        "child_crash_mid_case_only_rename",
        &work_dir,
        &marker,
        &tmp.path().join("child-settings.json"),
    );
    child.kill().unwrap();
    child.wait().unwrap();

    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let db = manager.active().unwrap().db();

    assert!(root.exists_exact_case(&src).unwrap());
    assert!(
        !root
            .exists_exact_case(&WorkPath::new("正文/01-Draft.md").unwrap())
            .unwrap()
    );
    assert_eq!(root.read(&src).unwrap(), b"keep my exact bytes");
    assert_eq!(get_file_by_path(db, &src).unwrap().unwrap().id, id_before);
    assert_eq!(list_ops(db).unwrap()[0].status, OpStatus::RolledBack);
}

#[test]
fn child_crash_mid_batch_link_rewrite() {
    let Some(work_dir) = std::env::var_os("ZEMBLA_CRASH_WORK_DIR") else {
        return;
    };
    let marker = PathBuf::from(std::env::var_os("ZEMBLA_CRASH_MARKER").unwrap());
    let settings_path = PathBuf::from(std::env::var_os("ZEMBLA_CRASH_SETTINGS").unwrap());
    let settings = SettingsStore::new(settings_path);
    let mut manager = WorkManager::new();
    open_work(&mut manager, Path::new(&work_dir), &settings).unwrap();
    let session = manager.active().unwrap();
    let root = WorkRoot::new(Path::new(&work_dir)).unwrap();

    let targets = [
        "正文/01-初入雨城/01-抵达之前/01-抵达.md",
        "正文/01-初入雨城/01-抵达之前/02-旧书店.md",
        "正文/01-初入雨城/01-抵达之前/03-雨夜.md",
        "设定/人物/林晚.md",
        "资料/笔记/雨城气候笔记.md",
    ];
    let steps = targets
        .iter()
        .enumerate()
        .map(|(i, rel)| {
            let wp = WorkPath::new(*rel).unwrap();
            let mut next = root.read(&wp).unwrap();
            next.extend_from_slice(
                format!(
                    "
<!-- rewritten {i} -->
"
                )
                .as_bytes(),
            );
            PlannedStep::WriteFile {
                path: wp,
                prev_bytes: None,
                next_bytes: next,
            }
        })
        .collect();

    let _ = execute_op_with_hook(
        &root,
        session.db(),
        OpPlan {
            kind: OpKind::RewriteLinks,
            detail: Some("批量链接更新测试".into()),
            steps,
        },
        |seq| {
            if seq == 1 {
                fs::write(&marker, b"step1").unwrap();
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                }
            }
        },
    );
}

#[test]
fn killed_mid_batch_link_rewrite_recovers_all_files() {
    let tmp = tempfile::tempdir().unwrap();
    let work_dir = tmp.path().join("中文作品_批量链接恢复");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let mut original_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut original_bytes);

    let settings = SettingsStore::new(tmp.path().join("parent-settings.json"));
    let ids_before: HashMap<String, String>;
    {
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        ids_before = list_active_files(manager.active().unwrap().db())
            .unwrap()
            .into_iter()
            .map(|f| (f.path.as_str().to_owned(), f.id))
            .collect();
    }

    let marker = tmp.path().join("links.marker");
    let mut child = spawn_and_wait_for_marker(
        "child_crash_mid_batch_link_rewrite",
        &work_dir,
        &marker,
        &tmp.path().join("child-settings.json"),
    );
    child.kill().unwrap();
    child.wait().unwrap();

    // 重新打开作品触发启动恢复。
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let db = manager.active().unwrap().db();

    assert_eq!(count_active_files(db).unwrap(), 45);
    let mut after_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut after_bytes);
    assert_eq!(after_bytes, original_bytes);

    for f in list_active_files(db).unwrap() {
        let key = f.path.as_str();
        assert_eq!(f.id, ids_before[key], "文件 ID 应保持不变：{key}");
        let disk_hash = blake3::hash(&after_bytes[key]).to_hex().to_string();
        assert_eq!(f.content_hash, disk_hash, "数据库哈希与磁盘不一致：{key}");
    }

    let ops = list_ops(db).unwrap();
    assert_eq!(ops.len(), 1);
    assert_eq!(ops[0].kind, OpKind::RewriteLinks);
    assert_eq!(ops[0].status, OpStatus::RolledBack);
}
