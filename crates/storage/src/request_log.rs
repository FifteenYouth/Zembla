//! Optional per-request diagnostics, outside all works and their backup sets.
//! The caller is responsible for supplying a credential-redacted trace. This
//! module never reads an endpoint, credentials, or a provider response itself.

use crate::{Error, Result, atomic, lock::WorkLock, work_fs::WorkRoot};
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use serde::Serialize;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use ulid::Ulid;
use zembla_core::path::WorkPath;

const APP_DIR: &str = "Zembla";
const DIRECTORY: &str = "agent-request-logs";
const MAX_RECORD_BYTES: usize = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 128 * 1024 * 1024;
const MAX_FILES: usize = 50;
const MAX_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const MAX_ORPHAN_AGE_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Serialize)]
pub struct RequestLogMeta {
    pub started_at_unix_ms: u64,
    pub duration_ms: u64,
    pub status: &'static str,
}

#[derive(Serialize)]
struct Record<'a, T> {
    version: u8,
    id: Ulid,
    #[serde(flatten)]
    meta: &'a RequestLogMeta,
    trace: Option<&'a T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    omitted: Option<&'static str>,
}

fn millis(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

pub fn log_clock_ms() -> u64 {
    millis(SystemTime::now())
}

/// Directory name and all output names are selected internally. Reuse the
/// app's no-follow directory guard for symlinks, junctions and renamed parents.
fn private_subdirectory(root: &WorkRoot, name: &str) -> Result<()> {
    let path = root.path().join(name);
    #[cfg(unix)]
    let created = {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)
    };
    #[cfg(not(unix))]
    let created = fs::create_dir(path);
    match created {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e.into()),
    }
}

fn in_directory<T>(local_data: &Path, run: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
    // The OS-provided profile directory is trusted. No work path or provider
    // URL is involved, and the app does not use the Windows *roaming* profile
    // for manuscript diagnostics.
    let root = WorkRoot::new(local_data)?;
    private_subdirectory(&root, APP_DIR)?;
    root.with_existing_subdirectory(&WorkPath::new(APP_DIR)?, |app_dir| {
        let app = WorkRoot::new(app_dir)?;
        private_subdirectory(&app, DIRECTORY)?;
        app.with_existing_subdirectory(&WorkPath::new(DIRECTORY)?, |dir| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if fs::metadata(dir)?.permissions().mode() & 0o077 != 0 {
                    return Err(Error::InvalidPath(
                        "请求日志目录的访问权限不是仅当前用户。".into(),
                    ));
                }
            }
            run(dir)
        })
    })
}

fn rotation_lock(dir: &Path) -> Result<WorkLock> {
    let dir = cap_std::fs::Dir::open_ambient_dir(dir, cap_std::ambient_authority())?;
    let file = dir
        .open_with(
            ".rotate.lock",
            cap_std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .follow(FollowSymlinks::No),
        )?
        .into_std();
    if !file.metadata()?.is_file() {
        return Err(Error::InvalidPath("请求日志锁不是普通文件。".into()));
    }
    for _ in 0..20 {
        match WorkLock::try_acquire(file.try_clone()?) {
            Ok(lock) => return Ok(lock),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(25))
            }
            Err(e) => return Err(e.into()),
        }
    }
    Err(io::Error::new(io::ErrorKind::WouldBlock, "请求日志目录正在轮转").into())
}

fn record_id(name: &str) -> Option<Ulid> {
    let text = name.strip_prefix("request-")?.strip_suffix(".json")?;
    let id = text.parse::<Ulid>().ok()?;
    (id.to_string() == text).then_some(id)
}

fn known_temporary_file(name: &str) -> bool {
    let Some((base, suffix)) = name.strip_prefix('.').and_then(|s| s.split_once(".json.")) else {
        return false;
    };
    let Some((pid, hex)) = suffix.strip_suffix(".tmp").and_then(|s| s.split_once('.')) else {
        return false;
    };
    record_id(&format!("{base}.json")).is_some()
        && pid.parse::<u32>().is_ok()
        && hex.len() == 8
        && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

// Prune only app-generated diagnostics. Arbitrary files and links in the folder
// are left alone. Do this before a write so the total/count cannot increase if
// an old file is locked and cannot be removed.
fn prune(dir: &Path, now: u64, reserve_count: usize, reserve_bytes: u64) -> Result<()> {
    let mut files = vec![];
    for item in fs::read_dir(dir)? {
        let item = item?;
        if !item.file_type()?.is_file() {
            continue;
        }
        let name = item.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if let Some(id) = record_id(name) {
            if now.saturating_sub(id.timestamp_ms()) >= MAX_AGE_MS {
                fs::remove_file(item.path())?;
            } else {
                files.push((id, item.metadata()?.len(), item.path()));
            }
        } else if known_temporary_file(name)
            && item
                .metadata()?
                .modified()
                .is_ok_and(|time| now.saturating_sub(millis(time)) >= MAX_ORPHAN_AGE_MS)
        {
            fs::remove_file(item.path())?;
        }
    }
    files.sort_unstable_by_key(|(id, _, _)| *id);
    let mut count = files.len().saturating_add(reserve_count);
    let mut total = files
        .iter()
        .fold(reserve_bytes, |sum, (_, size, _)| sum.saturating_add(*size));
    for (_, size, path) in files {
        if count <= MAX_FILES && total <= MAX_TOTAL_BYTES {
            break;
        }
        fs::remove_file(path)?;
        count -= 1;
        total = total.saturating_sub(size);
    }
    Ok(())
}

struct LimitedBytes(Vec<u8>);
impl Write for LimitedBytes {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_RECORD_BYTES.saturating_sub(self.0.len()) {
            return Err(io::Error::other("request log size limit"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) fn write<T: Serialize>(base: &Path, meta: &RequestLogMeta, trace: &T) -> Result<()> {
    let id = Ulid::generate();
    let record = Record {
        version: 1,
        id,
        meta,
        trace: Some(trace),
        omitted: None,
    };
    let mut output = LimitedBytes(Vec::new());
    let bytes = match serde_json::to_writer(&mut output, &record) {
        Ok(()) => output.0,
        Err(e) if e.is_io() => serde_json::to_vec(&Record {
            trace: None,
            omitted: Some("record_size_limit"),
            ..record
        })?,
        Err(e) => return Err(e.into()),
    };
    in_directory(base, |dir| {
        let _lock = rotation_lock(dir)?;
        prune(dir, log_clock_ms(), 1, bytes.len() as u64)?;
        atomic::atomic_create(&dir.join(format!("request-{id}.json")), &bytes)
    })
}

pub fn open_folder(base: &Path) -> Result<PathBuf> {
    in_directory(base, |dir| {
        let _lock = rotation_lock(dir)?;
        prune(dir, log_clock_ms(), 0, 0)?;
        Ok(dir.to_owned())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recent::SettingsStore;
    use serde_json::{Value, json};

    fn test_meta() -> RequestLogMeta {
        RequestLogMeta {
            started_at_unix_ms: log_clock_ms(),
            duration_ms: 200,
            status: "completed",
        }
    }

    fn records(dir: &Path) -> Vec<PathBuf> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(|item| {
                let item = item.unwrap();
                record_id(item.file_name().to_str()?)?;
                Some(item.path())
            })
            .collect()
    }

    #[test]
    fn disabled_by_default_writes_nothing_then_saves_only_in_app_config() {
        let temp = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(temp.path().join("settings.json"));
        let trace = json!({"request":{"messages":[{"content":"本地书稿"}],"tools":[]}});
        assert!(!store.agent_request_log_enabled().unwrap());
        store
            .save_agent_request_log(temp.path(), &test_meta(), &trace)
            .unwrap();
        assert!(!temp.path().join(APP_DIR).exists());

        store
            .set_desktop(&json!({"agent_request_logs":true}))
            .unwrap();
        store
            .save_agent_request_log(temp.path(), &test_meta(), &trace)
            .unwrap();
        let folder = open_folder(temp.path()).unwrap();
        assert_eq!(
            folder,
            WorkRoot::new(temp.path())
                .unwrap()
                .path()
                .join(APP_DIR)
                .join(DIRECTORY)
        );
        let files = records(&folder);
        assert_eq!(files.len(), 1);
        let record: Value = serde_json::from_slice(&fs::read(&files[0]).unwrap()).unwrap();
        assert_eq!(record["status"], "completed");
        assert_eq!(record["duration_ms"], 200);
        assert_eq!(record["trace"], trace);

        store
            .set_desktop(&json!({"agent_request_logs":false}))
            .unwrap();
        store
            .save_agent_request_log(temp.path(), &test_meta(), &json!({"unused":true}))
            .unwrap();
        assert_eq!(records(&folder), files);
    }

    #[test]
    fn rotates_by_age_count_and_budget_without_touching_other_files() {
        let temp = tempfile::tempdir().unwrap();
        let dir = open_folder(temp.path()).unwrap();
        let now = log_clock_ms();
        let stale = dir.join(format!(
            "request-{}.json",
            Ulid::from_parts(now - MAX_AGE_MS - 1000, 0)
        ));
        let unrelated = dir.join("keep.json");
        fs::write(&stale, b"past").unwrap();
        fs::write(&unrelated, b"user").unwrap();
        for n in 0..MAX_FILES {
            let label = Ulid::from_parts(now - 100, n as u128);
            fs::write(dir.join(format!("request-{label}.json")), b"ok").unwrap();
        }
        write(temp.path(), &test_meta(), &json!({"ok":true})).unwrap();
        assert!(!stale.exists());
        assert!(unrelated.exists());
        assert_eq!(records(&dir).len(), MAX_FILES);
        prune(&dir, log_clock_ms(), 1, MAX_TOTAL_BYTES).unwrap();
        assert!(records(&dir).is_empty());
        assert!(unrelated.exists());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_redirected_folder() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let app_dir = a.path().join(APP_DIR);
        fs::create_dir(&app_dir).unwrap();
        std::os::unix::fs::symlink(b.path(), app_dir.join(DIRECTORY)).unwrap();
        assert!(write(a.path(), &test_meta(), &json!({"secret":"no"})).is_err());
        assert_eq!(fs::read_dir(b.path()).unwrap().count(), 0);
    }
}
