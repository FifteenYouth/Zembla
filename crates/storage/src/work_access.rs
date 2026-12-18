//! 作品打开与导入。目录操作经目录句柄完成，并在打开私有目录前用
//! [`WorkRoot`](crate::work_fs::WorkRoot) 拒绝链接与 junction（T1.3a）。
use crate::{
    Error, Result,
    db::WorkDb,
    recent::SettingsStore,
    work_fs::WorkRoot,
    work_manager::{OpenedWork, WorkManager},
    work_session::OpenError,
};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use std::{
    io::{self, Read},
    path::Path,
    sync::Arc,
};
use zembla_core::work::{LevelDef, Manifest};

#[derive(Debug, thiserror::Error)]
pub enum AccessError {
    #[error("该作品已在另一个窗口打开。")]
    Locked,
    #[error("这个文件夹还不是作品，请先确认是否导入。")]
    ImportRequired,
    #[error("这个文件夹已经是作品，不能再次导入。")]
    AlreadyExists,
    #[error("作品清单无法读取或格式不正确。")]
    InvalidManifest,
    #[error("此作品格式较旧，需要迁移后才能打开。")]
    OlderVersion,
    #[error("操作未完成：{0}")]
    Io(#[from] io::Error),
    #[error(
        "Windows 拒绝当前进程将这部作品移入回收站。若从受限开发环境启动，请在系统桌面直接启动微火后重试。"
    )]
    RecycleDenied(#[source] trash::Error),
    #[error("作品内有文件仍被占用，请关闭使用这些文件的程序后重试。")]
    RecycleInUse(#[source] trash::Error),
    #[error("系统回收站未能接收这部作品。")]
    RecycleFailed(#[source] trash::Error),
    #[error("{0}")]
    Storage(#[from] Error),
}
impl From<OpenError> for AccessError {
    fn from(e: OpenError) -> Self {
        match e {
            OpenError::Locked => Self::Locked,
            OpenError::InvalidManifest => Self::InvalidManifest,
            OpenError::OlderVersion => Self::OlderVersion,
            OpenError::Io(e) => Self::Io(e),
            OpenError::Storage(e) => Self::Storage(e),
        }
    }
}

fn open_root(path: &Path) -> Result<Dir> {
    if !path.is_absolute() {
        return Err(Error::InvalidPath("请选择有效的作品文件夹".into()));
    }
    Ok(Dir::open_ambient_dir(path, ambient_authority())?)
}
fn open_private(root: &Dir, path: &Path) -> Result<(WorkRoot, Dir)> {
    let work_root = WorkRoot::new(path)?;
    work_root.check_private_dir()?;
    Ok((work_root, open_private_dir(root)?))
}
fn init_work_db(
    work_root: &WorkRoot,
    manifest: &Manifest,
) -> std::result::Result<Arc<WorkDb>, OpenError> {
    work_root.check_private_dir()?;
    let db_path = work_root.path().join(".zembla").join("project.db");
    let db = Arc::new(WorkDb::open(&db_path)?);
    crate::op_log::recover_pending_ops(work_root, &db)?;
    crate::index::scan_work(work_root, &db, manifest)?;
    Ok(db)
}
fn open_private_dir(root: &Dir) -> io::Result<Dir> {
    match root.create_dir(".zembla") {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    root.open_dir_nofollow(".zembla")
}
fn open_lock(private: &Dir, create: bool) -> io::Result<std::fs::File> {
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(true)
        .create(create)
        .follow(FollowSymlinks::No);
    Ok(private.open_with("lock", &options)?.into_std())
}
fn manifest_file(root: &Dir) -> io::Result<cap_std::fs::File> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    root.open_with("zembla.json", &options)
}
fn read_file(mut file: cap_std::fs::File) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}
fn root_path(path: &Path) -> io::Result<String> {
    let canonical = dunce::canonicalize(path)?;
    Ok(canonical.to_string_lossy().into_owned())
}

fn recycle_error(error: trash::Error) -> AccessError {
    // Win32 与 Windows Shell 分别使用系统错误码与 HRESULT。
    match &error {
        trash::Error::Os { code, .. } => match *code as u32 {
            5 | 0x8007_0005 | 0x8027_0021 => AccessError::RecycleDenied(error),
            32 | 33 | 0x8007_0020 | 0x8007_0021 | 0x8027_0027 => AccessError::RecycleInUse(error),
            _ => AccessError::RecycleFailed(error),
        },
        _ => AccessError::RecycleFailed(error),
    }
}

/// 回收最近作品前，用受控记录、规范路径、清单 ID 和作品锁共同校验目标。
pub fn trash_recent(
    manager: &WorkManager,
    settings: &SettingsStore,
    id: &str,
    path: &str,
) -> std::result::Result<bool, AccessError> {
    if manager.active().is_some() {
        return Err(AccessError::Locked);
    }
    let invalid = || Error::InvalidPath("最近作品的位置或标识已变化，请重新打开作品核对。".into());
    if !settings
        .recent_works()?
        .iter()
        .any(|entry| entry.id == id && entry.path == path)
    {
        return Err(invalid().into());
    }
    let target = Path::new(path);
    if !target.is_absolute() || target.parent().is_none() || root_path(target)? != path {
        return Err(invalid().into());
    }
    let root = open_root(target)?;
    let private = root.open_dir_nofollow(".zembla")?;
    let lock =
        crate::lock::WorkLock::try_acquire(open_lock(&private, false)?).map_err(|error| {
            if error.kind() == io::ErrorKind::WouldBlock {
                AccessError::Locked
            } else {
                AccessError::Io(error)
            }
        })?;
    let manifest: Manifest = serde_json::from_slice(&read_file(manifest_file(&root)?)?)
        .map_err(|_| AccessError::InvalidManifest)?;
    if manifest.id != id || root_path(target)? != path {
        return Err(invalid().into());
    }
    drop(private);
    drop(root);
    trash::delete(target).map_err(recycle_error)?;
    drop(lock);
    Ok(settings.remove_recycled(id, path).is_ok())
}

/// 打开已存在清单的作品。未找到清单时不创建任何文件。
pub fn open_work(
    manager: &mut WorkManager,
    path: &Path,
    settings: &SettingsStore,
) -> std::result::Result<OpenedWork, AccessError> {
    let root = open_root(path)?;
    let file = match manifest_file(&root) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(AccessError::ImportRequired),
        Err(e) => return Err(e.into()),
    };
    let (work_root, private) = open_private(&root, path)?;
    let lock = open_lock(&private, true)?;
    let canonical = root_path(path)?;
    Ok(manager.open_with_db(
        canonical,
        lock,
        || read_file(file),
        |manifest| init_work_db(&work_root, manifest),
        settings,
    )?)
}

/// 在已明确确认的文件夹中创建清单与私有目录，绝不覆盖已有清单或改动已有文稿。
/// 临时文件和目标均通过目录句柄操作；hard link 保证已有目标不被覆盖。
pub fn import_work(
    manager: &mut WorkManager,
    path: &Path,
    title: &str,
    levels: Vec<LevelDef>,
    settings: &SettingsStore,
) -> std::result::Result<OpenedWork, AccessError> {
    let manifest = Manifest::new(
        title.to_owned(),
        Manifest::new_id(),
        crate::work::current_utc()?,
        levels,
    )
    .map_err(Error::from)?;
    let mut bytes = serde_json::to_vec_pretty(&manifest).map_err(Error::from)?;
    bytes.push(b'\n');
    let root = open_root(path)?;
    match root.symlink_metadata("zembla.json") {
        Ok(_) => return Err(AccessError::AlreadyExists),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let (work_root, private) = open_private(&root, path)?;
    let lock = open_lock(&private, true)?;
    let canonical = root_path(path)?;
    let result = manager.open_with_db(
        canonical,
        lock,
        || {
            crate::atomic::create_manifest(&root, &bytes)?;
            Ok(bytes)
        },
        |opened_manifest| init_work_db(&work_root, opened_manifest),
        settings,
    );
    match result {
        Ok(opened) => Ok(opened),
        Err(OpenError::Io(e)) if e.kind() == io::ErrorKind::AlreadyExists => {
            Err(AccessError::AlreadyExists)
        }
        Err(e) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn levels() -> Vec<LevelDef> {
        vec![LevelDef {
            key: "chapter".into(),
            name: "章".into(),
            numbering: "global".into(),
            style: "chinese".into(),
            extra: Default::default(),
        }]
    }
    #[test]
    fn import_keeps_all_existing_bytes_and_cannot_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let book = tmp.path().join("已有作品");
        fs::create_dir(&book).unwrap();
        let original = b"\xef\xbb\xbfhello\r\n";
        fs::write(book.join("旧稿.md"), original).unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        assert!(matches!(
            open_work(&mut manager, &book, &settings),
            Err(AccessError::ImportRequired)
        ));
        assert!(!book.join(".zembla").exists());
        let opened = import_work(&mut manager, &book, "旧稿", levels(), &settings).unwrap();
        assert_eq!(opened.title, "旧稿");
        assert_eq!(fs::read(book.join("旧稿.md")).unwrap(), original);
        let before = fs::read(book.join("zembla.json")).unwrap();
        assert!(matches!(
            import_work(&mut WorkManager::new(), &book, "其他", levels(), &settings),
            Err(AccessError::AlreadyExists)
        ));
        assert_eq!(fs::read(book.join("zembla.json")).unwrap(), before);
        assert!(matches!(
            open_work(&mut WorkManager::new(), &book, &settings),
            Err(AccessError::Locked)
        ));
        manager.close();
        assert!(open_work(&mut manager, &book, &settings).is_ok());
    }
    #[cfg(unix)]
    #[test]
    fn private_directory_symlink_to_outside_is_rejected() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let book = tmp.path().join("book");
        fs::create_dir(&book).unwrap();
        symlink(outside.path(), book.join(".zembla")).unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        assert!(import_work(&mut WorkManager::new(), &book, "book", levels(), &settings).is_err());
        assert!(!outside.path().join("lock").exists());
        assert!(!book.join("zembla.json").exists());
    }
    #[test]
    fn open_new_work_and_record_recent() {
        let tmp = tempfile::tempdir().unwrap();
        let book = crate::work::create_work(tmp.path(), "新书", levels()).unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        let opened = open_work(&mut manager, &book, &settings).unwrap();
        assert_eq!(opened.title, "新书");
        assert!(opened.recent_saved);
        assert_eq!(settings.recent_works().unwrap().len(), 1);
        manager.close();
        assert!(open_work(&mut manager, &book, &settings).is_ok());
    }
    #[cfg(windows)]
    #[test]
    fn trash_recent_checks_identity_and_lock_before_recycling_the_whole_folder() {
        // Compare the same Shell operation with/without an open lock-file handle.
        // Use disposable directories, never an actual user's work.
        let runner = std::env::var_os("RUNNER_TEMP").map(std::path::PathBuf::from);
        let test_default = std::env::temp_dir();
        for base in std::iter::once(test_default).chain(runner) {
            let fixture = tempfile::tempdir_in(&base).unwrap();
            for mode in ["plain", "open", "locked", "outside-link"] {
                let source = fixture.path().join(mode);
                fs::create_dir_all(source.join(".zembla")).unwrap();
                fs::write(source.join("draft.md"), "disposable").unwrap();
                fs::write(source.join(".zembla/lock"), "").unwrap();
                let root = open_root(&source).unwrap();
                let nested = root.open_dir_nofollow(".zembla").unwrap();
                let file = if mode == "outside-link" {
                    let alias = fixture.path().join("external-lock");
                    fs::hard_link(source.join(".zembla/lock"), &alias).unwrap();
                    Some(
                        fs::OpenOptions::new()
                            .read(true)
                            .write(true)
                            .open(alias)
                            .unwrap(),
                    )
                } else {
                    (mode != "plain").then(|| open_lock(&nested, false).unwrap())
                };
                let (handle, lock) = if matches!(mode, "locked" | "outside-link") {
                    (
                        None,
                        Some(crate::lock::WorkLock::try_acquire(file.unwrap()).unwrap()),
                    )
                } else {
                    (file, None)
                };
                drop(nested);
                drop(root);
                let result = trash::delete(&source);
                eprintln!(
                    "RECYCLE_DIAGNOSTIC base={base:?} mode={mode} result={result:?} source_exists={}",
                    source.exists()
                );
                drop((handle, lock));
            }
            if let Ok(items) = trash::os_limited::list() {
                let fixture_root = dunce::canonicalize(fixture.path()).unwrap();
                let matches = items
                    .into_iter()
                    .filter(|item| item.original_path().parent() == Some(fixture_root.as_path()));
                trash::os_limited::restore_all(matches).unwrap();
            }
        }
        let tmp = tempfile::tempdir().unwrap();
        let book = crate::work::create_work(tmp.path(), "新书", levels()).unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        let opened = open_work(&mut manager, &book, &settings).unwrap();
        let path = Path::new(&opened.path);
        assert_eq!(
            path.parent().unwrap(),
            dunce::canonicalize(tmp.path()).unwrap()
        );
        assert!(matches!(
            trash_recent(&WorkManager::new(), &settings, &opened.id, &opened.path),
            Err(AccessError::Locked)
        ));
        let session = manager.active().unwrap();
        let database = Arc::downgrade(session.db());
        let watcher = crate::watcher::WorkWatcher::start(
            path.to_owned(),
            Arc::clone(session.db()),
            Arc::new(std::sync::Mutex::new(session.manifest().clone())),
            |_| {},
        )
        .unwrap();
        watcher.stop();
        manager.close();
        assert!(database.upgrade().is_none());
        let original = settings.recent_works().unwrap().pop().unwrap();
        let mut stale = original.clone();
        stale.id = "stale".into();
        settings.record_opened(stale).unwrap();
        assert!(trash_recent(&manager, &settings, "stale", &opened.path).is_err());
        assert!(path.join("zembla.json").is_file());
        assert_eq!(settings.recent_works().unwrap().len(), 1);
        settings.record_opened(original).unwrap();
        assert!(trash_recent(&manager, &settings, &opened.id, &opened.path).unwrap());
        assert!(!path.exists());
        assert!(settings.recent_works().unwrap().is_empty());
        if let Ok(items) = trash::os_limited::list() {
            let matches = items
                .into_iter()
                .filter(|item| item.original_path() == path);
            trash::os_limited::restore_all(matches).unwrap();
        }
    }

    #[test]
    fn recycle_reports_shell_denial_as_a_readable_error() {
        let error = recycle_error(trash::Error::Os {
            code: 0x8027_0021_u32 as i32,
            description: "access denied to the source".into(),
        });
        assert!(matches!(error, AccessError::RecycleDenied(_)));
        assert!(error.to_string().contains("Windows 拒绝当前进程"));
        assert!(!error.to_string().contains("access denied to the source"));
    }
    #[cfg(unix)]
    #[test]
    fn manifest_symlink_to_outside_is_not_opened() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let book = tmp.path().join("book");
        fs::create_dir(&book).unwrap();
        fs::write(outside.path().join("manifest"), b"secret").unwrap();
        symlink(outside.path().join("manifest"), book.join("zembla.json")).unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        assert!(open_work(&mut WorkManager::new(), &book, &settings).is_err());
        assert!(!book.join(".zembla").exists());
        assert_eq!(
            fs::read(outside.path().join("manifest")).unwrap(),
            b"secret"
        );
    }
    #[test]
    fn open_child_helper() {
        let Some(book) = std::env::var_os("ZEMBLA_OPEN_TEST_BOOK") else {
            return;
        };
        let ready = std::env::var_os("ZEMBLA_OPEN_TEST_READY").unwrap();
        let settings_path = std::env::var_os("ZEMBLA_OPEN_TEST_SETTINGS").unwrap();
        let settings = SettingsStore::new(std::path::PathBuf::from(settings_path));
        let mut manager = WorkManager::new();
        open_work(&mut manager, Path::new(&book), &settings).unwrap();
        fs::write(ready, b"ready").unwrap();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    }
    #[test]
    fn process_exit_releases_open_work_lock() {
        use std::{
            process::{Command, Stdio},
            time::{Duration, Instant},
        };
        let tmp = tempfile::tempdir().unwrap();
        let book = crate::work::create_work(tmp.path(), "测试作品", levels()).unwrap();
        let ready = tmp.path().join("ready");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "work_access::tests::open_child_helper",
                "--nocapture",
            ])
            .env("ZEMBLA_OPEN_TEST_BOOK", &book)
            .env("ZEMBLA_OPEN_TEST_READY", &ready)
            .env(
                "ZEMBLA_OPEN_TEST_SETTINGS",
                tmp.path().join("child-settings.json"),
            )
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while !ready.exists() && Instant::now() < deadline {
            if let Some(status) = child.try_wait().unwrap() {
                panic!("子进程提前退出：{status}");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        if !ready.exists() {
            let _ = child.kill();
            let _ = child.wait();
            panic!("子进程未就绪");
        }
        let settings = SettingsStore::new(tmp.path().join("parent-settings.json"));
        let mut manager = WorkManager::new();
        let blocked = open_work(&mut manager, &book, &settings);
        let killed = child.kill();
        let _ = child.wait();
        killed.unwrap();
        assert!(matches!(blocked, Err(AccessError::Locked)));
        assert!(open_work(&mut manager, &book, &settings).is_ok());
    }
}
