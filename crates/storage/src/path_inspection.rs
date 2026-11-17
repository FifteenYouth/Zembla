//! 现存路径中的链接检查，仅用于诊断，不能单独作为文件操作的安全授权。
//! 实际读写请使用 [`crate::work_fs::WorkRoot`]。
//!
//! 检查与之后的读写之间，其他进程可能替换路径组件；不存在的部分也可能
//! 被随后创建。接入真实操作之前必须另行解决这种竞态并测试，不能只先
//! 调用这里再按路径读写，就声称防住了所有路径逃逸。
use crate::{Error, Result};
use std::{fs, io, path::Path};
use zembla_core::path::WorkPath;

/// 检查当前已存在的各段，遇到符号链接或 Windows 重解析点一律拒绝。
/// 这是一种保守的诊断规则：连指向作品内的链接也会被拒绝。
/// 仅检查当下状态，不提供抗并发替换保证。作品根由受信任的调用方选择；
/// 根本身通过 canonicalize 解析，根以下的链接会被拒绝。
pub fn inspect_existing_components(root: &Path, relative: &WorkPath) -> Result<()> {
    let mut current = fs::canonicalize(root)?;
    if !current.is_dir() {
        return Err(Error::InvalidPath("作品位置不是文件夹".into()));
    }
    for segment in relative.as_str().split('/') {
        current.push(segment);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if is_reparse_or_symlink(&metadata) => {
                return Err(Error::InvalidPath("路径包含链接或重解析点".into()));
            }
            Ok(_) => {}
            // 剩余组件尚不存在，不能保证以后不会出现链接。
            Err(err) if err.kind() == io::ErrorKind::NotFound => break,
            Err(err) => return Err(err.into()),
        }
    }
    Ok(())
}

fn is_reparse_or_symlink(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ordinary_and_missing_paths_can_be_inspected() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("大纲")).unwrap();
        assert!(
            inspect_existing_components(root.path(), &WorkPath::new("大纲/新章.md").unwrap())
                .is_ok()
        );
        assert!(
            inspect_existing_components(
                &root.path().join("不存在"),
                &WorkPath::new("大纲/章.md").unwrap()
            )
            .is_err()
        );
    }
    #[cfg(unix)]
    #[test]
    fn symlink_outside_root_is_rejected() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        symlink(outside.path(), root.path().join("链接")).unwrap();
        let err = inspect_existing_components(root.path(), &WorkPath::new("链接/秘密.md").unwrap());
        assert!(matches!(err, Err(Error::InvalidPath(_))));
    }
    #[cfg(windows)]
    #[test]
    fn junction_outside_root_is_rejected() {
        // Junction 通常无需开启 Windows 开发者模式；只在临时目录中创建。
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let link = root.path().join("junction");
        let output = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(outside.path())
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "无法创建 junction：{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let err =
            inspect_existing_components(root.path(), &WorkPath::new("junction/秘密.md").unwrap());
        assert!(matches!(err, Err(Error::InvalidPath(_))));
    }
}
