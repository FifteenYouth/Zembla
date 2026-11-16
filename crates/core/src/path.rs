//! 作品内相对路径：只处理字符串规则，不访问文件系统。
//!
//! 字符串合法不代表实际目标一定留在作品根目录：符号链接、junction 和
//! 并发替换等风险必须由存储层在实际文件操作时另行防护。
use crate::{Error, Result};
use serde::{Deserialize, Deserializer, Serialize};
use std::{fmt, path::PathBuf};

/// 使用 `/` 分隔、相对于作品根的非空路径。
#[derive(Clone, Debug, Eq, PartialEq, Hash, Serialize)]
#[serde(transparent)]
pub struct WorkPath(String);

impl WorkPath {
    /// 创建并校验路径。不会访问文件系统。
    pub fn new(path: impl Into<String>) -> Result<Self> {
        let path = path.into();
        if path.is_empty() || path.starts_with('/') || path.contains('\\') || path.contains(':') {
            return Err(Error::InvalidPath("请输入作品内的相对路径".into()));
        }
        for component in path.split('/') {
            if component.is_empty()
                || component == "."
                || component == ".."
                || component.trim().is_empty()
                || component.ends_with(['.', ' '])
                || component.eq_ignore_ascii_case(".zembla")
                || crate::naming::is_reserved_windows_name(component)
                || component
                    .chars()
                    .any(|c| c <= '\u{1f}' || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
            {
                return Err(Error::InvalidPath("路径包含不允许的部分".into()));
            }
        }
        Ok(Self(path))
    }

    /// 作品内使用 `/` 分隔的路径。
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// 转换为本机相对路径；此方法不检查链接，也不授权磁盘访问。
    pub fn to_relative_path_buf(&self) -> PathBuf {
        self.0.split('/').collect()
    }
}

impl TryFrom<String> for WorkPath {
    type Error = Error;
    fn try_from(value: String) -> Result<Self> {
        Self::new(value)
    }
}
impl fmt::Display for WorkPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl<'de> Deserialize<'de> for WorkPath {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        Self::new(value).map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permits_relative_chinese_emoji_and_mixed_paths() {
        for s in ["大纲/01-雨夜.md", "设定/中English 😀.md", "資料/é.md"] {
            let p = WorkPath::new(s).unwrap();
            assert_eq!(p.as_str(), s);
            assert_eq!(p.to_relative_path_buf(), s.split('/').collect::<PathBuf>());
            assert_eq!(
                serde_json::from_str::<WorkPath>(&serde_json::to_string(&p).unwrap()).unwrap(),
                p
            );
        }
    }
    #[test]
    fn rejects_escape_absolute_and_private_paths() {
        for s in [
            "",
            " ",
            "../章节.md",
            "大纲/../正文",
            "./foo",
            "/tmp/a",
            "C:/a",
            "C:a",
            "\\\\server\\share",
            "a\\b",
            "a//b",
            "a/",
            ".zembla",
            ".ZEMBLA/cache",
            "a/.zembla/b",
        ] {
            assert!(WorkPath::new(s).is_err(), "{s:?}");
            assert!(
                serde_json::from_str::<WorkPath>(&serde_json::to_string(s).unwrap()).is_err(),
                "{s:?}"
            );
        }
    }
    #[test]
    fn rejects_windows_invalid_components_and_trailing_periods() {
        for s in [
            "a/ ",
            "a/末尾.",
            "a/末尾 ",
            "a/问?",
            "a/流:数据",
            "a/\0",
            "a/CON.md",
            "A/lpt9",
            "CON .txt",
        ] {
            assert!(WorkPath::new(s).is_err(), "{s:?}");
        }
    }
}
