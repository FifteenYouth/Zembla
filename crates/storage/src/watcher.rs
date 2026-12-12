//! 作品目录文件监听与自身写入过滤（T3.5）。
//!
//! 见 `docs/plan/04-存储与快照.md` 第 2.4、3 节：
//! - 使用 `notify` + `notify-debouncer-full`（300ms 去抖）递归监听作品根目录；
//! - 忽略 `.zembla/`、`*.tmp`、`desktop.ini`、`Thumbs.db`；
//! - 维护全局 `SelfWriteRegistry`，写入期间置入 `pending`，结束后移入 `recent` 保留 2 秒，
//!   路径经 `dunce::simplified` 去掉 `\\?\` 前缀并统一大小写比较，过滤自身保存与内部操作；
//! - 收到外部重命名/增删改事件时自动同步 SQLite `files`（改名保留 `file_id`）与 `links` 表，
//!   再把过滤后的事件回调给上层（Tauri 命令层推送 `fs:changed` / `fs:renamed`）。

use crate::{Error, Result, db::WorkDb, index::scan_work, work_fs::WorkRoot};
use notify::{
    EventKind, RecommendedWatcher, RecursiveMode,
    event::{ModifyKind, RenameMode},
};
use notify_debouncer_full::{DebounceEventResult, Debouncer, RecommendedCache, new_debouncer};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use zembla_core::{path::WorkPath, work::Manifest};

/// 去抖间隔：300ms（见 04 第 3 节）。
pub const WATCH_DEBOUNCE: Duration = Duration::from_millis(300);

/// 自身写入结束后在 `recent` 表中的保留窗口：2 秒（见 04 第 3 节）。
pub const SELF_WRITE_TTL: Duration = Duration::from_secs(2);

/// 自身写入登记表，防止本应用写入触发外部修改提示。
#[derive(Debug, Default)]
pub struct SelfWriteRegistry {
    inner: Mutex<RegistryState>,
}

#[derive(Debug, Default)]
struct RegistryState {
    pending: HashMap<String, usize>,
    recent: HashMap<String, Instant>,
}

/// 持有某路径的写入期登记；离开作用域时自动将路径移入 2 秒 `recent` 窗口。
pub struct SelfWriteGuard {
    registry: &'static SelfWriteRegistry,
    key: String,
}

impl Drop for SelfWriteGuard {
    fn drop(&mut self) {
        self.registry.finish_key(&self.key);
    }
}

static GLOBAL_SELF_WRITE_REGISTRY: OnceLock<SelfWriteRegistry> = OnceLock::new();

/// 返回进程级共享的 `SelfWriteRegistry`，由 `atomic_write` 与 `WorkRoot` 自动登记。
pub fn global_self_write_registry() -> &'static SelfWriteRegistry {
    GLOBAL_SELF_WRITE_REGISTRY.get_or_init(SelfWriteRegistry::default)
}

impl SelfWriteRegistry {
    /// 创建独立实例（用于单元测试）。
    pub fn new() -> Self {
        Self::default()
    }

    /// 登记即将写入的路径，返回 RAII 守卫；守卫释放后该路径在 `recent` 中继续保留 2 秒。
    pub fn register(&'static self, path: &Path) -> SelfWriteGuard {
        let key = normalize_registry_key(path);
        self.begin_key(&key);
        SelfWriteGuard {
            registry: self,
            key,
        }
    }

    /// 在非静态实例上开始登记（供测试使用）。
    pub fn begin(&self, path: &Path) {
        let key = normalize_registry_key(path);
        self.begin_key(&key);
    }

    /// 在非静态实例上结束登记并进入 2 秒保留窗口（供测试使用）。
    pub fn finish(&self, path: &Path) {
        let key = normalize_registry_key(path);
        self.finish_key(&key);
    }

    fn begin_key(&self, key: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            *guard.pending.entry(key.to_owned()).or_insert(0) += 1;
        }
    }

    fn finish_key(&self, key: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            let remove = match guard.pending.get_mut(key) {
                Some(count) if *count > 1 => {
                    *count -= 1;
                    false
                }
                Some(_) => true,
                None => false,
            };
            if remove {
                guard.pending.remove(key);
            }
            guard.recent.insert(key.to_owned(), Instant::now());
        }
    }

    /// 判断某绝对路径是否属于本应用正在写入或 2 秒内刚刚写入的目标。
    pub fn is_self_write(&self, path: &Path) -> bool {
        self.is_self_write_at(path, Instant::now())
    }

    /// 带显式时间戳的检查入口（供确定性时间窗口测试使用）。
    pub fn is_self_write_at(&self, path: &Path, now: Instant) -> bool {
        let key = normalize_registry_key(path);
        let Ok(mut guard) = self.inner.lock() else {
            return false;
        };
        guard
            .recent
            .retain(|_, ts| now.saturating_duration_since(*ts) <= SELF_WRITE_TTL);
        if guard.pending.contains_key(&key) {
            return true;
        }
        guard
            .recent
            .get(&key)
            .is_some_and(|ts| now.saturating_duration_since(*ts) <= SELF_WRITE_TTL)
    }
}

/// 统一路径比较格式：`dunce::simplified` 去 `\\?\` 前缀、斜杠归一、Windows 下小写折叠。
pub fn normalize_registry_key(path: &Path) -> String {
    let simplified = dunce::simplified(path);
    let raw = simplified.to_string_lossy().replace('\\', "/");
    let trimmed = raw.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_owned()
    }
}

/// 过滤后的外部文件变更类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FsChangeKind {
    Created,
    Modified,
    Removed,
}

/// 过滤并归一化后的作品内外部事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsWatchEvent {
    Changed { path: String, kind: FsChangeKind },
    Renamed { from: String, to: String },
}

/// 作品目录监听器；离开作用域时自动停止后台监听线程。
pub struct WorkWatcher {
    debouncer: Debouncer<RecommendedWatcher, RecommendedCache>,
}

impl WorkWatcher {
    /// 等待最后一批事件处理结束，释放回调持有的项目数据库。
    pub fn stop(self) {
        self.debouncer.stop();
    }

    /// 启动对 `work_root` 的递归监听（300ms 去抖）；外部变更自动更新数据库后触发 `on_events`。
    pub fn start<F>(
        work_root_path: PathBuf,
        db: Arc<WorkDb>,
        manifest: Arc<Mutex<Manifest>>,
        on_events: F,
    ) -> Result<Self>
    where
        F: Fn(Vec<FsWatchEvent>) + Send + Sync + 'static,
    {
        let canonical_root = dunce::canonicalize(&work_root_path)?;
        let root_for_cb = canonical_root.clone();
        let on_events = Arc::new(on_events);

        let mut debouncer = new_debouncer(WATCH_DEBOUNCE, None, move |res: DebounceEventResult| {
            let Ok(raw_events) = res else {
                if let Err(errs) = res {
                    tracing::warn!(count = errs.len(), "作品目录文件监听收到错误");
                }
                return;
            };
            let parsed =
                collect_external_events(&root_for_cb, &raw_events, global_self_write_registry());
            if parsed.is_empty() {
                return;
            }
            if let Err(err) = sync_external_events_to_db(&root_for_cb, &db, &manifest, &parsed) {
                tracing::warn!(error = %err, "外部文件变更同步数据库失败");
            }
            on_events(parsed);
        })
        .map_err(|e| Error::Io(std::io::Error::other(format!("启动文件监听失败：{e}"))))?;

        debouncer
            .watch(&canonical_root, RecursiveMode::Recursive)
            .map_err(|e| Error::Io(std::io::Error::other(format!("监听作品目录失败：{e}"))))?;

        Ok(Self { debouncer })
    }
}

/// 判断路径是否属于应忽略的私有/临时/系统文件（`.zembla/`、`*.tmp`、`desktop.ini`、`Thumbs.db`）。
pub fn should_ignore_rel_path(rel: &str) -> bool {
    if rel.is_empty() {
        return true;
    }
    for seg in rel.split('/') {
        if seg.eq_ignore_ascii_case(".zembla") {
            return true;
        }
    }
    let file_name = rel.rsplit('/').next().unwrap_or(rel);
    let lower = file_name.to_ascii_lowercase();
    lower.ends_with(".tmp") || lower == "desktop.ini" || lower == "thumbs.db"
}

fn to_work_rel_path(canonical_root: &Path, abs_path: &Path) -> Option<String> {
    let simplified_root = dunce::simplified(canonical_root);
    let simplified_path = dunce::simplified(abs_path);
    let rel = simplified_path.strip_prefix(simplified_root).ok()?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    let trimmed = rel_str.trim_matches('/');
    if trimmed.is_empty() || should_ignore_rel_path(trimmed) {
        return None;
    }
    WorkPath::new(trimmed).ok().map(|wp| wp.as_str().to_owned())
}

fn collect_external_events(
    canonical_root: &Path,
    debounced: &[notify_debouncer_full::DebouncedEvent],
    registry: &SelfWriteRegistry,
) -> Vec<FsWatchEvent> {
    let mut out = Vec::new();
    let mut seen_changes: HashSet<(String, u8)> = HashSet::new();
    let mut seen_renames: HashSet<(String, String)> = HashSet::new();

    for item in debounced {
        let ev = &item.event;
        match &ev.kind {
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)) if ev.paths.len() >= 2 => {
                let from_abs = &ev.paths[0];
                let to_abs = &ev.paths[1];
                if registry.is_self_write(from_abs) || registry.is_self_write(to_abs) {
                    continue;
                }
                match (
                    to_work_rel_path(canonical_root, from_abs),
                    to_work_rel_path(canonical_root, to_abs),
                ) {
                    (Some(from), Some(to)) if from != to => {
                        if seen_renames.insert((from.clone(), to.clone())) {
                            out.push(FsWatchEvent::Renamed { from, to });
                        }
                    }
                    (Some(from), None) => {
                        if seen_changes.insert((from.clone(), 2)) {
                            out.push(FsWatchEvent::Changed {
                                path: from,
                                kind: FsChangeKind::Removed,
                            });
                        }
                    }
                    (None, Some(to)) if seen_changes.insert((to.clone(), 0)) => {
                        out.push(FsWatchEvent::Changed {
                            path: to,
                            kind: FsChangeKind::Created,
                        });
                    }
                    _ => {}
                }
            }
            EventKind::Create(_) => {
                for p in &ev.paths {
                    if registry.is_self_write(p) {
                        continue;
                    }
                    if let Some(rel) = to_work_rel_path(canonical_root, p)
                        && seen_changes.insert((rel.clone(), 0))
                    {
                        out.push(FsWatchEvent::Changed {
                            path: rel,
                            kind: FsChangeKind::Created,
                        });
                    }
                }
            }
            EventKind::Remove(_) => {
                for p in &ev.paths {
                    if registry.is_self_write(p) {
                        continue;
                    }
                    if let Some(rel) = to_work_rel_path(canonical_root, p)
                        && seen_changes.insert((rel.clone(), 2))
                    {
                        out.push(FsWatchEvent::Changed {
                            path: rel,
                            kind: FsChangeKind::Removed,
                        });
                    }
                }
            }
            EventKind::Modify(_) => {
                for p in &ev.paths {
                    if registry.is_self_write(p) || p.is_dir() {
                        continue;
                    }
                    if let Some(rel) = to_work_rel_path(canonical_root, p)
                        && seen_changes.insert((rel.clone(), 1))
                    {
                        out.push(FsWatchEvent::Changed {
                            path: rel,
                            kind: FsChangeKind::Modified,
                        });
                    }
                }
            }
            _ => {}
        }
    }

    out
}

fn sync_external_events_to_db(
    canonical_root: &Path,
    db: &WorkDb,
    manifest: &Arc<Mutex<Manifest>>,
    events: &[FsWatchEvent],
) -> Result<()> {
    // 1. 先处理外部改名，尽量保留原 file_id 与快照历史关联。
    for ev in events {
        if let FsWatchEvent::Renamed { from, to } = ev {
            db.with_conn(|conn| {
                let tx = conn.transaction()?;
                tx.execute(
                    "UPDATE files SET path = ?1, deleted_at = NULL
                     WHERE path = ?2 AND deleted_at IS NULL
                       AND NOT EXISTS (SELECT 1 FROM files WHERE path = ?1)",
                    params![to, from],
                )?;
                tx.commit()?;
                Ok(())
            })?;
        }
    }

    // 2. 刷新 files / links 索引以同步新增、修改、删除及目录改名后的所有子文件。
    let manifest_snapshot = manifest
        .lock()
        .map_err(|_| Error::DbState("作品清单锁已损坏".into()))?
        .clone();
    let root = WorkRoot::new(canonical_root)?;
    scan_work(&root, db, &manifest_snapshot)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn self_write_registry_normalizes_case_prefix_and_two_second_ttl() {
        let reg = SelfWriteRegistry::new();
        let verbatim = Path::new(r"\\?\D:\Works\雨城\正文\01-Rain.md");
        let plain_lower = Path::new(r"d:/works/雨城/正文/01-rain.md");

        assert!(!reg.is_self_write(plain_lower));
        reg.begin(verbatim);
        assert!(reg.is_self_write(plain_lower));

        reg.finish(verbatim);
        let now = Instant::now();
        assert!(reg.is_self_write_at(plain_lower, now + Duration::from_millis(1500)));
        assert!(!reg.is_self_write_at(plain_lower, now + Duration::from_secs(3)));
    }

    #[test]
    fn ignores_private_dir_temp_and_windows_system_files() {
        assert!(should_ignore_rel_path(".zembla/project.db"));
        assert!(should_ignore_rel_path(".zembla/project.db-wal"));
        assert!(should_ignore_rel_path("正文/.01-雨夜.md.1234.tmp"));
        assert!(should_ignore_rel_path("正文/desktop.ini"));
        assert!(should_ignore_rel_path("设定/Thumbs.db"));
        assert!(!should_ignore_rel_path("正文/01-雨夜.md"));
        assert!(!should_ignore_rel_path("设定/人物/林晚.md"));
    }
}
