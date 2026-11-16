//! 不访问路径的作品会话基础；尚未接入应用命令。
//!
//! 调用方负责安全打开锁文件，并在提供的闭包中安全读取清单。本模块本身不打开或写入作品路径。
use crate::lock::WorkLock;
use std::{fs::File, io};
use zembla_core::work::Manifest;

/// 已读取清单并持有锁的会话。释放此对象时一并释放锁。
#[derive(Debug)]
pub struct WorkSession {
    manifest: Manifest,
    read_only: bool,
    _lock: WorkLock,
}

/// 当前仅区分锁冲突、无效清单和其他 I/O 错误。
#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("该作品已在另一个窗口打开。")]
    Locked,
    #[error("无法识别作品清单，请检查文件是否完整。")]
    InvalidManifest,
    #[error("此作品格式较旧，需要迁移后才能打开。")]
    OlderVersion,
    #[error("无法打开作品锁：{0}")]
    Io(#[from] io::Error),
}

impl WorkSession {
    /// 先加锁，再由调用方读取清单字节，最后构造会话。
    /// 不创建或删除锁文件，不写入清单。
    pub fn try_open(
        lock_file: File,
        load_manifest: impl FnOnce() -> io::Result<Vec<u8>>,
    ) -> Result<Self, OpenError> {
        let lock = WorkLock::try_acquire(lock_file).map_err(|err| {
            if err.kind() == io::ErrorKind::WouldBlock {
                OpenError::Locked
            } else {
                OpenError::Io(err)
            }
        })?;
        let bytes = load_manifest()?;
        let manifest: Manifest =
            serde_json::from_slice(&bytes).map_err(|_| OpenError::InvalidManifest)?;
        if manifest.format != "zembla-work" {
            return Err(OpenError::InvalidManifest);
        }
        if manifest.format_version < 1 {
            return Err(OpenError::OlderVersion);
        }
        let read_only = manifest.format_version > 1;
        Ok(Self {
            manifest,
            read_only,
            _lock: lock,
        })
    }
    pub fn manifest(&self) -> &Manifest {
        &self.manifest
    }
    pub fn read_only(&self) -> bool {
        self.read_only
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use zembla_core::work::LevelDef;
    fn input(version: u32) -> Vec<u8> {
        let mut m = Manifest::new(
            "测试".into(),
            "id".into(),
            "2026-01-01T00:00:00Z".into(),
            vec![LevelDef {
                key: "chapter".into(),
                name: "章".into(),
                numbering: "global".into(),
                style: "chinese".into(),
                extra: Default::default(),
            }],
        )
        .unwrap();
        m.format_version = version;
        serde_json::to_vec(&m).unwrap()
    }
    #[test]
    fn opening_is_exclusive_and_closing_releases() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("lock");
        let open = || {
            OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(&p)
                .unwrap()
        };
        let first = WorkSession::try_open(open(), || Ok(input(1))).unwrap();
        assert!(!first.read_only());
        let mut loaded = false;
        assert!(matches!(
            WorkSession::try_open(open(), || {
                loaded = true;
                Ok(input(1))
            }),
            Err(OpenError::Locked)
        ));
        assert!(!loaded, "锁冲突时不应读取清单");
        drop(first);
        assert!(WorkSession::try_open(open(), || Ok(input(1))).is_ok());
    }
    #[test]
    fn newer_versions_read_only_and_invalid_manifests_rejected() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("lock");
        let open = || {
            OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(&p)
                .unwrap()
        };
        assert!(
            WorkSession::try_open(open(), || Ok(input(2)))
                .unwrap()
                .read_only()
        );
        assert!(matches!(
            WorkSession::try_open(open(), || Ok(b"not json".to_vec())),
            Err(OpenError::InvalidManifest)
        ));
        assert!(matches!(
            WorkSession::try_open(open(), || Ok(input(0))),
            Err(OpenError::OlderVersion)
        ));
    }
}
