//! 安全替换文件的底层实现。
//!
//! 只写调用方传入的字节，不进行编码、换行、路径授权或并发冲突处理。
//! 临时文件在目标同一目录中创建，原文件不会在替换之前被删除或截断。
//! 成功调用不能保证所有文件系统、设备和断电场景下的持久性；调用方仍须
//! 配合路径校验、冲突检测、快照和独立备份。

use std::collections::hash_map::RandomState;
use std::fs::{self, File, OpenOptions};
use std::hash::{BuildHasher, Hasher};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::{Error, Result};

/// 在已打开的作品目录中创建清单；目标存在时绝不替换。
pub(crate) fn create_manifest(root: &cap_std::fs::Dir, bytes: &[u8]) -> io::Result<()> {
    use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
    use cap_std::fs::OpenOptions;
    let temporary = format!(
        ".zembla-import-{}.tmp",
        zembla_core::work::Manifest::new_id()
    );
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true).follow(FollowSymlinks::No);
    let mut file = root.open_with(&temporary, &opts)?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        root.hard_link(&temporary, root, "zembla.json")?;
        Ok(())
    })();
    let _ = root.remove_file(&temporary);
    result
}

/// 原子创建一个空文件。独占创建由文件系统保证，同名目标保持原样。
pub(crate) fn atomic_create_empty(path: &Path) -> Result<()> {
    let _self_write_guard = crate::watcher::global_self_write_registry().register(path);
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(_) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Err(Error::AlreadyExists),
        Err(err) => Err(err.into()),
    }
}

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);
const MAX_NAME_ATTEMPTS: usize = 32;

/// 写入字节并尝试用同目录临时文件替换目标。
///
/// 调用方负责保证路径在允许范围内，并处理并发写入及外部修改。
/// 返回 [`Error::DirectorySyncAfterReplace`] 时替换已经成功，不能当作原文件
/// 未变化，也不能盲目重试；调用方应保留内存内容并检查目标状态。
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    atomic_write_inner(path, bytes, || {}, sync_parent, Publish::Replace)
}

/// 原子发布包含初始内容的新文件，已有目标保持原样。
pub(crate) fn atomic_create(path: &Path, bytes: &[u8]) -> Result<()> {
    atomic_write_inner(path, bytes, || {}, sync_parent, Publish::Create)
}

/// 与 [`atomic_write`] 相同，但在替换前调用 `before_replace`（供路径安全层测试）。
pub(crate) fn atomic_write_with_hook<F: FnOnce()>(
    path: &Path,
    bytes: &[u8],
    before_replace: F,
) -> Result<()> {
    atomic_write_inner(path, bytes, before_replace, sync_parent, Publish::Replace)
}

enum Publish {
    Replace,
    Create,
}

fn atomic_write_inner<F, S>(
    path: &Path,
    bytes: &[u8],
    before_replace: F,
    sync_directory: S,
    publish: Publish,
) -> Result<()>
where
    F: FnOnce(),
    S: FnOnce(&Path) -> io::Result<()>,
{
    let name = path
        .file_name()
        .ok_or_else(|| Error::InvalidPath("目标路径必须包含文件名".to_owned()))?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let _self_write_guard = crate::watcher::global_self_write_registry().register(path);
    let (mut temp, file) = create_temp(parent, name)?;
    let mut file = file;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);

    before_replace();
    match publish {
        Publish::Replace => {
            replace_with_retry(&temp.path, path)?;
            temp.replaced = true;
        }
        Publish::Create => {
            publish_new(&temp.path, path)?;
            // Windows 以移动发布。其他平台以硬链接发布，由 TempFile 清除旧链接。
            temp.replaced = cfg!(windows);
        }
    }
    sync_directory(parent).map_err(|source| Error::DirectorySyncAfterReplace { source })?;
    Ok(())
}

fn create_temp(parent: &Path, name: &std::ffi::OsStr) -> Result<(TempFile, File)> {
    for _ in 0..MAX_NAME_ATTEMPTS {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed));
        let suffix = hasher.finish() as u32;
        let mut temp_name = std::ffi::OsString::from(".");
        temp_name.push(name);
        temp_name.push(format!(".{}.{suffix:08x}.tmp", std::process::id()));
        let temp_path = parent.join(temp_name);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
        {
            Ok(file) => {
                return Ok((
                    TempFile {
                        path: temp_path,
                        replaced: false,
                    },
                    file,
                ));
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err.into()),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "无法创建唯一临时文件").into())
}

struct TempFile {
    path: PathBuf,
    replaced: bool,
}

impl Drop for TempFile {
    fn drop(&mut self) {
        if !self.replaced {
            // 只清理本次 create_new 创建的临时文件，绝不删除目标文件。
            if let Err(err) = fs::remove_file(&self.path) {
                tracing::warn!(path = ?self.path, error = %err, "清理临时文件失败");
            }
        }
    }
}

#[cfg(windows)]
fn replace_with_retry(from: &Path, to: &Path) -> Result<()> {
    retry_windows_move(|| move_windows(from, to, true), std::thread::sleep)
}

fn publish_new(from: &Path, to: &Path) -> Result<()> {
    #[cfg(windows)]
    let result = move_windows(from, to, false);
    #[cfg(not(windows))]
    let result = fs::hard_link(from, to);
    match result {
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Err(Error::AlreadyExists),
        Err(err) => Err(err.into()),
        Ok(()) => Ok(()),
    }
}

#[cfg(any(windows, test))]
pub(crate) fn retry_windows_move<M, S>(mut move_file: M, mut sleep: S) -> Result<()>
where
    M: FnMut() -> io::Result<()>,
    S: FnMut(std::time::Duration),
{
    const DELAYS_MS: [u64; 5] = [100, 200, 400, 800, 1600];
    for delay in DELAYS_MS {
        match move_file() {
            Ok(()) => return Ok(()),
            Err(err) if matches!(err.raw_os_error(), Some(5 | 32)) => {
                sleep(std::time::Duration::from_millis(delay));
            }
            Err(err) => return Err(err.into()),
        }
    }
    match move_file() {
        Ok(()) => Ok(()),
        Err(err) if matches!(err.raw_os_error(), Some(5 | 32)) => {
            Err(Error::FileLocked(err.to_string()))
        }
        Err(err) => Err(err.into()),
    }
}

#[cfg(not(windows))]
fn replace_with_retry(from: &Path, to: &Path) -> Result<()> {
    fs::rename(from, to)?;
    Ok(())
}

#[cfg(windows)]
fn move_windows(from: &Path, to: &Path, replace: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }

    fn wide(path: &Path) -> io::Result<Vec<u16>> {
        let mut units: Vec<u16> = path.as_os_str().encode_wide().collect();
        if units.contains(&0) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "路径包含空字符",
            ));
        }
        units.push(0);
        Ok(units)
    }

    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
    let from = wide(from)?;
    let to = wide(to)?;
    // SAFETY: 两个缓冲区在调用期间有效、以 NUL 结尾，标志值来自 Win32 API。
    let mut flags = MOVEFILE_WRITE_THROUGH;
    if replace {
        flags |= MOVEFILE_REPLACE_EXISTING;
    }
    let ok = unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), flags) };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(windows)]
pub(crate) fn sync_parent(parent: &Path) -> io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const SHARE_ALL: u32 = 0x1 | 0x2 | 0x4;
    OpenOptions::new()
        .access_mode(GENERIC_WRITE)
        .share_mode(SHARE_ALL)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(parent)?
        .sync_all()
}

#[cfg(not(windows))]
pub(crate) fn sync_parent(parent: &Path) -> io::Result<()> {
    File::open(parent)?.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    use tempfile::tempdir;

    #[cfg(windows)]
    fn write_outcome_is_published(result: Result<()>) {
        match result {
            Ok(()) | Err(Error::DirectorySyncAfterReplace { .. }) => {}
            Err(err) => panic!("替换失败: {err:?}"),
        }
    }

    #[test]
    fn create_replace_and_preserve_exact_bytes_in_chinese_path() {
        let root = tempdir().unwrap();
        let dir = root.path().join("作品文件夹");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("第一章.md");
        let first = b"\xef\xbb\xbfhello\r\n";
        atomic_write(&path, first).expect("正常写入必须完整成功，包括目录同步");
        assert_eq!(fs::read(&path).unwrap(), first);
        let second = "新内容\r\n".as_bytes();
        atomic_write(&path, second).expect("正常替换必须完整成功，包括目录同步");
        assert_eq!(fs::read(&path).unwrap(), second);
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    }

    #[test]
    fn parent_sync_failure_reports_that_replace_already_happened() {
        let root = tempdir().unwrap();
        let path = root.path().join("稿件.md");
        fs::write(&path, b"old").unwrap();
        let result = atomic_write_inner(
            &path,
            b"new",
            || {},
            |_| Err(io::Error::other("模拟目录同步失败")),
            Publish::Replace,
        );
        assert!(matches!(
            result,
            Err(Error::DirectorySyncAfterReplace { .. })
        ));
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn invalid_parent_does_not_create_target() {
        let root = tempdir().unwrap();
        let path = root.path().join("missing").join("a.md");
        assert!(atomic_write(&path, b"new").is_err());
        assert!(!path.exists());
    }

    #[test]
    fn windows_transient_lock_retries_with_expected_delays() {
        let mut attempts = 0;
        let mut delays = Vec::new();
        retry_windows_move(
            || {
                attempts += 1;
                if attempts <= 2 {
                    Err(io::Error::from_raw_os_error(32))
                } else {
                    Ok(())
                }
            },
            |duration| delays.push(duration.as_millis()),
        )
        .unwrap();
        assert_eq!(attempts, 3);
        assert_eq!(delays, [100, 200]);
    }

    #[test]
    fn windows_persistent_lock_returns_locked_after_five_retries() {
        let mut attempts = 0;
        let mut delays = Vec::new();
        let result = retry_windows_move(
            || {
                attempts += 1;
                Err(io::Error::from_raw_os_error(32))
            },
            |duration| delays.push(duration.as_millis()),
        );
        assert!(matches!(result, Err(Error::FileLocked(_))));
        assert_eq!(attempts, 6);
        assert_eq!(delays, [100, 200, 400, 800, 1600]);
    }

    #[test]
    fn windows_other_error_is_not_retried() {
        let mut attempts = 0;
        let result = retry_windows_move(
            || {
                attempts += 1;
                Err(io::Error::from_raw_os_error(87))
            },
            |_| panic!("不应重试"),
        );
        assert!(matches!(result, Err(Error::Io(_))));
        assert_eq!(attempts, 1);
    }

    #[test]
    fn child_waits_before_replace() {
        let Some(target) = std::env::var_os("ZEMBLA_TEST_TARGET") else {
            return;
        };
        let marker = PathBuf::from(std::env::var_os("ZEMBLA_TEST_MARKER").unwrap());
        let _ = atomic_write_inner(
            Path::new(&target),
            b"new content",
            || {
                fs::write(marker, b"ready").unwrap();
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                }
            },
            sync_parent,
            Publish::Replace,
        );
    }

    #[test]
    fn killed_before_replace_keeps_old_file() {
        let root = tempdir().unwrap();
        let target = root.path().join("稿件.md");
        let marker = root.path().join("ready.marker");
        fs::write(&target, b"old content").unwrap();
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "atomic::tests::child_waits_before_replace",
                "--nocapture",
            ])
            .env("ZEMBLA_TEST_TARGET", &target)
            .env("ZEMBLA_TEST_MARKER", &marker)
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        while !marker.exists() {
            if let Some(status) = child.try_wait().unwrap() {
                panic!("子进程过早结束: {status}");
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("等待子进程超时");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        child.kill().unwrap();
        child.wait().unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"old content");
    }

    #[cfg(windows)]
    #[test]
    fn real_windows_lock_release_allows_retry() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = tempdir().unwrap();
        let target = root.path().join("锁定测试.md");
        fs::write(&target, b"old").unwrap();
        let locked = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&target)
            .unwrap();
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(450));
            drop(locked);
        });
        let start = Instant::now();
        let result = atomic_write(&target, b"new");
        releaser.join().unwrap();
        write_outcome_is_published(result);
        assert!(start.elapsed() >= Duration::from_millis(300));
        assert_eq!(fs::read(&target).unwrap(), b"new");
    }

    #[cfg(windows)]
    #[test]
    fn real_windows_lock_exhaustion_preserves_old_file() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = tempdir().unwrap();
        let target = root.path().join("锁定测试.md");
        fs::write(&target, b"old").unwrap();
        let locked = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&target)
            .unwrap();
        let result = atomic_write(&target, b"new");
        assert!(matches!(result, Err(Error::FileLocked(_))));
        drop(locked);
        assert_eq!(fs::read(&target).unwrap(), b"old");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }
}
