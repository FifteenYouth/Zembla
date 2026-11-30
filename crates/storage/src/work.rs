//! 创建新作品与读写清单。
//!
//! 父目录由用户选择，视为可信；作品内的文件夹与文件一律经
//! [`WorkRoot`](crate::work_fs::WorkRoot) 的路径安全边界创建和读写。
use crate::{Error, Result, work_fs::WorkRoot};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zembla_core::{
    naming::{to_file_stem, validate_display_name},
    path::WorkPath,
    work::{GROUPS, LevelDef, Manifest},
};

/// 创建一个全新的作品。若目录已存在，绝不写入或覆盖它。
/// 失败时保留新建的不完整目录，避免递归删除可能出现的外部数据。
pub fn create_work(parent: &Path, title: &str, levels: Vec<LevelDef>) -> Result<PathBuf> {
    validate_display_name(title)?;
    let manifest = Manifest::new(title.to_owned(), Manifest::new_id(), current_utc()?, levels)?;
    let root = parent.join(to_file_stem(title));
    match fs::create_dir(&root) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err(Error::AlreadyExists),
        Err(e) => return Err(e.into()),
    }
    populate_work(&root, &manifest).map_err(|source| Error::IncompleteWork {
        path: root.clone(),
        source: Box::new(source),
    })?;
    Ok(root)
}

fn populate_work(root: &Path, manifest: &Manifest) -> Result<()> {
    let work = WorkRoot::new(root)?;
    for group in GROUPS {
        work.create_dir(&WorkPath::new(group)?)?;
    }
    // 层级模板调用方仍可创建旧版目录，微火的空白作品只初始化一级内容目录。
    if !manifest.levels.is_empty() {
        for group in ["灵感", "网页摘录", "笔记"] {
            work.create_dir(&WorkPath::new(format!("资料/{group}"))?)?;
        }
        work.write(&WorkPath::new("大纲/_大纲.md")?, b"")?;
    }
    // 私有目录不属于作品内容路径，直接在刚新建的作品根下创建。
    work.check_private_dir()?;
    let private = work.path().join(".zembla");
    fs::create_dir(&private)?;
    set_hidden(&private)?;
    fs::create_dir(private.join("cache"))?;
    write_manifest(root, manifest)?;
    Ok(())
}

fn manifest_path() -> Result<WorkPath> {
    Ok(WorkPath::new("zembla.json")?)
}

/// 读作品清单；不跟随链接。
pub fn read_manifest(root: &Path) -> Result<Manifest> {
    let bytes = WorkRoot::new(root)?.read(&manifest_path()?)?;
    Ok(serde_json::from_slice(&bytes)?)
}

/// 写回作品清单；保留已读入的未知字段。调用方负责版本及并发冲突检查。
pub fn write_manifest(root: &Path, manifest: &Manifest) -> Result<()> {
    let mut bytes = serde_json::to_vec_pretty(manifest)?;
    bytes.push(b'\n');
    WorkRoot::new(root)?.write(&manifest_path()?, &bytes)
}

#[cfg(windows)]
fn set_hidden(path: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileAttributesW(name: *const u16) -> u32;
        fn SetFileAttributesW(name: *const u16, attributes: u32) -> i32;
    }
    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "路径包含空字符",
        ));
    }
    wide.push(0);
    // SAFETY: 缓冲区以 NUL 结尾且调用期间有效。
    let attributes = unsafe { GetFileAttributesW(wide.as_ptr()) };
    if attributes == u32::MAX {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: 同上，保留原有属性并增加 HIDDEN。
    if unsafe { SetFileAttributesW(wide.as_ptr(), attributes | 0x2) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
#[cfg(not(windows))]
fn set_hidden(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// UNIX 秒转 UTC RFC3339。使用公历日算法，时间早于纪元时拒绝创建。
pub fn current_utc() -> Result<String> {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Error::InvalidPath("系统时间不正确，请检查电脑的日期和时间".into()))?
        .as_secs();
    format_utc(seconds)
        .ok_or_else(|| Error::InvalidPath("系统时间不正确，请检查电脑的日期和时间".into()))
}
fn format_utc(seconds: u64) -> Option<String> {
    let days = i64::try_from(seconds / 86_400).ok()?;
    let z = days.checked_add(719_468)?;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    let year = y + i64::from(month <= 2);
    if !(0..=9999).contains(&year) {
        return None;
    }
    let rem = seconds % 86_400;
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem / 60 % 60,
        rem % 60
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Map, json};
    fn level() -> LevelDef {
        LevelDef {
            key: "chapter".into(),
            name: "章".into(),
            numbering: "global".into(),
            style: "chinese".into(),
            extra: Map::new(),
        }
    }
    #[test]
    fn creates_structure_in_chinese_path_and_rejects_existing() {
        let temp = tempfile::tempdir().unwrap();
        let parent = temp.path().join("中文父目录");
        fs::create_dir(&parent).unwrap();
        let root = create_work(&parent, "雨城?", vec![level()]).unwrap();
        assert_eq!(root.file_name().unwrap(), "雨城？");
        for g in GROUPS {
            assert!(root.join(g).is_dir());
        }
        for g in ["灵感", "网页摘录", "笔记"] {
            assert!(root.join("资料").join(g).is_dir());
        }
        assert!(root.join(".zembla").join("cache").is_dir());
        assert_eq!(fs::read(root.join("大纲/_大纲.md")).unwrap(), b"");
        let m = read_manifest(&root).unwrap();
        assert_eq!(m.title, "雨城?");
        assert_eq!(m.format_version, 1);
        assert_eq!(m.id.len(), 26);
        assert!(m.created_at.ends_with('Z'));
        assert!(matches!(
            create_work(&parent, "雨城?", vec![level()]),
            Err(Error::AlreadyExists)
        ));
        assert_eq!(read_manifest(&root).unwrap(), m);
    }
    #[test]
    fn preserves_unknown_fields_through_file_write() {
        let temp = tempfile::tempdir().unwrap();
        let root = create_work(temp.path(), "作品", vec![level()]).unwrap();
        let mut m = read_manifest(&root).unwrap();
        m.extra.insert("future".into(), json!({"a": 1}));
        m.groups.extra.insert("futureGroup".into(), json!("保留"));
        m.levels[0].extra.insert("futureLevel".into(), json!(true));
        m.agent.extra.insert("futureAgent".into(), json!(4));
        write_manifest(&root, &m).unwrap();
        assert_eq!(read_manifest(&root).unwrap(), m);
    }
    #[test]
    fn rejects_invalid_input_before_creating_directory() {
        let temp = tempfile::tempdir().unwrap();
        let invalid_level = LevelDef {
            key: "".into(),
            name: "章".into(),
            numbering: "global".into(),
            style: "chinese".into(),
            extra: Map::new(),
        };
        assert!(create_work(temp.path(), "  ", vec![level()]).is_err());
        assert!(create_work(temp.path(), "新作品", vec![invalid_level]).is_err());
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 0);
    }
    #[test]
    fn utc_conversion_known_dates() {
        assert_eq!(format_utc(0).unwrap(), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc(951_782_400).unwrap(), "2000-02-29T00:00:00Z");
        assert_eq!(format_utc(1_704_067_200).unwrap(), "2024-01-01T00:00:00Z");
    }
}
