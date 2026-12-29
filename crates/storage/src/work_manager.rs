//! 会话管理：调用方负责安全打开句柄与读取清单。
//! 本模块不解析、访问或修改作品路径。
use crate::{
    db::WorkDb,
    recent::{RecentWork, SettingsStore},
    work_session::{OpenError, WorkSession},
};
use std::{fs::File, io, path::PathBuf, sync::Arc};
use zembla_core::{
    harness::ids::{InstanceGeneration, WorkInstanceId},
    work::Manifest,
};

/// 每个应用实例至多持有一个作品；失败时保留原会话。
#[derive(Debug, Default)]
pub struct WorkManager {
    active: Option<WorkSession>,
    active_path: Option<PathBuf>,
    next_generation: u64,
}

/// 已打开作品的信息。记录最近作品失败不会使打开失败。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenedWork {
    pub id: String,
    pub title: String,
    pub path: String,
    pub read_only: bool,
    pub recent_saved: bool,
}

impl WorkManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// lock_file 与 load_manifest 必须由调用方以经过验证的安全方式获取。
    /// path 为供最近作品列表使用的、调用方确认的规范路径。
    pub fn open(
        &mut self,
        path: String,
        lock_file: File,
        load_manifest: impl FnOnce() -> io::Result<Vec<u8>>,
        settings: &SettingsStore,
    ) -> Result<OpenedWork, OpenError> {
        self.open_with_db(
            path,
            lock_file,
            load_manifest,
            |_| Ok(Arc::new(WorkDb::open_in_memory()?)),
            settings,
        )
    }

    /// 打开作品并初始化磁盘数据库与扫描索引；任一步失败均保留原有会话。
    pub fn open_with_db(
        &mut self,
        path: String,
        lock_file: File,
        load_manifest: impl FnOnce() -> io::Result<Vec<u8>>,
        init_db: impl FnOnce(&Manifest) -> Result<Arc<WorkDb>, OpenError>,
        settings: &SettingsStore,
    ) -> Result<OpenedWork, OpenError> {
        let next_gen_num = self
            .next_generation
            .checked_add(1)
            .ok_or_else(|| OpenError::Storage(crate::Error::DbState("作品实例代次溢出".into())))?;
        let generation = InstanceGeneration::new(next_gen_num)
            .map_err(|e| OpenError::Storage(crate::Error::from(e)))?;
        let instance_id = WorkInstanceId::generate();
        let session = WorkSession::try_open_with_db_and_generation(
            lock_file,
            load_manifest,
            init_db,
            instance_id,
            generation,
        )?;
        let manifest = session.manifest();
        let id = manifest.id.clone();
        let title = manifest.title.clone();
        let read_only = session.read_only();
        let recent_saved = settings
            .record_opened(RecentWork {
                id: id.clone(),
                title: title.clone(),
                path: path.clone(),
                extra: Default::default(),
            })
            .is_ok();
        self.next_generation = next_gen_num;
        self.active_path = Some(PathBuf::from(&path));
        self.active = Some(session);
        Ok(OpenedWork {
            id,
            title,
            path,
            read_only,
            recent_saved,
        })
    }

    /// 关闭当前作品并释放锁；未打开时不报错。
    pub fn close(&mut self) {
        self.active = None;
        self.active_path = None;
    }

    pub fn active(&self) -> Option<&WorkSession> {
        self.active.as_ref()
    }

    pub fn active_mut(&mut self) -> Option<&mut WorkSession> {
        self.active.as_mut()
    }

    pub fn active_path(&self) -> Option<&PathBuf> {
        self.active_path.as_ref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use zembla_core::work::{LevelDef, Manifest};
    fn manifest() -> Vec<u8> {
        let level = LevelDef {
            key: "chapter".into(),
            name: "章".into(),
            numbering: "global".into(),
            style: "chinese".into(),
            extra: Default::default(),
        };
        serde_json::to_vec(
            &Manifest::new(
                "测试".into(),
                "id".into(),
                "2026-01-01T00:00:00Z".into(),
                vec![level],
            )
            .unwrap(),
        )
        .unwrap()
    }
    fn file(path: &std::path::Path) -> File {
        OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .unwrap()
    }
    #[test]
    fn open_records_recent_and_close_releases_lock() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let lock = tmp.path().join("lock");
        let mut manager = WorkManager::new();
        let opened = manager
            .open(
                "test-work".into(),
                file(&lock),
                || Ok(manifest()),
                &settings,
            )
            .unwrap();
        assert!(opened.recent_saved && !opened.read_only);
        assert_eq!(settings.recent_works().unwrap()[0].path, "test-work");
        assert!(matches!(
            WorkSession::try_open(file(&lock), || Ok(manifest())),
            Err(OpenError::Locked)
        ));
        manager.close();
        assert!(manager.active().is_none());
        assert!(WorkSession::try_open(file(&lock), || Ok(manifest())).is_ok());
    }
    #[test]
    fn failed_open_preserves_old_work_and_lock() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let lock = tmp.path().join("first.lock");
        let mut manager = WorkManager::new();
        manager
            .open("first".into(), file(&lock), || Ok(manifest()), &settings)
            .unwrap();
        let second = tmp.path().join("second.lock");
        assert!(
            manager
                .open(
                    "second".into(),
                    file(&second),
                    || Ok(b"invalid".to_vec()),
                    &settings
                )
                .is_err()
        );
        assert!(manager.active().is_some());
        assert!(matches!(
            WorkSession::try_open(file(&lock), || Ok(manifest())),
            Err(OpenError::Locked)
        ));
        assert!(WorkSession::try_open(file(&second), || Ok(manifest())).is_ok());
    }
    #[test]
    fn settings_error_does_not_fail_open_or_destroy_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        fs::write(&path, b"broken").unwrap();
        let settings = SettingsStore::new(&path);
        let mut manager = WorkManager::new();
        let opened = manager
            .open(
                "first".into(),
                file(&tmp.path().join("lock")),
                || Ok(manifest()),
                &settings,
            )
            .unwrap();
        assert!(!opened.recent_saved && manager.active().is_some());
        assert_eq!(fs::read(path).unwrap(), b"broken");
    }
    #[test]
    fn reopen_increments_instance_generation_and_failed_open_keeps_previous() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let lock = tmp.path().join("book.lock");
        let mut manager = WorkManager::new();
        manager
            .open("book".into(), file(&lock), || Ok(manifest()), &settings)
            .unwrap();
        let first_id = manager.active().unwrap().instance_id().clone();
        let first_gen = manager.active().unwrap().instance_generation();
        assert_eq!(first_gen, InstanceGeneration::INITIAL);

        let bad_lock = tmp.path().join("bad.lock");
        assert!(
            manager
                .open(
                    "bad".into(),
                    file(&bad_lock),
                    || Ok(b"invalid".to_vec()),
                    &settings
                )
                .is_err()
        );
        assert_eq!(manager.active().unwrap().instance_id(), &first_id);
        assert_eq!(manager.active().unwrap().instance_generation(), first_gen);

        manager.close();
        manager
            .open("book".into(), file(&lock), || Ok(manifest()), &settings)
            .unwrap();
        let second_id = manager.active().unwrap().instance_id().clone();
        let second_gen = manager.active().unwrap().instance_generation();
        assert_ne!(second_id, first_id);
        assert_eq!(second_gen.value(), first_gen.value() + 1);
    }
}
