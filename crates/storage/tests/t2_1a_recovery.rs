//! T2.1a 崩溃恢复集成测试：通过真实子进程杀掉模拟大小写改名中途崩溃，
//! 验证重新打开作品后磁盘与数据库完全一致。

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use zembla_core::{path::WorkPath, work::LevelDef};
use zembla_storage::{
    index::get_file_by_path,
    op_log::{OpKind, OpPlan, OpStatus, execute_op_with_hook, list_ops, push_rename_steps},
    recent::SettingsStore,
    work::create_work,
    work_access::open_work,
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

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
