//! Windows 文件名与作品内节点编号的纯逻辑。
//!
//! 名称归一化和比较只是应用层规则；新建、改名时仍需由存储层以文件系统
//! 的实际结果处理重名。不能仅靠这些函数保证操作的原子性。
use crate::{Error, Result};
use caseless::Caseless;
use unicode_normalization::UnicodeNormalization;

/// 显示名称最多包含的 Unicode 标量值数量。
pub const MAX_DISPLAY_NAME_CHARS: usize = 80;

/// 校验显示名称。调用转换函数前，调用方应先校验。
pub fn validate_display_name(name: &str) -> Result<()> {
    if name.chars().count() > MAX_DISPLAY_NAME_CHARS {
        return Err(Error::InvalidName("名称不能超过 80 个字符".into()));
    }
    if name.trim().is_empty() || to_file_stem(name).is_empty() {
        return Err(Error::InvalidName("名称不能为空".into()));
    }
    Ok(())
}

/// 将显示名称转成 Windows 可用的文件名，不负责检测与现有文件的冲突。
/// 输入的长度和空名称须先使用 [`validate_display_name`] 校验。
pub fn to_file_stem(display_name: &str) -> String {
    let mapped: String = display_name
        .nfc()
        .filter_map(|c| match c {
            '\u{0000}'..='\u{001f}' => None,
            '<' => Some('＜'),
            '>' => Some('＞'),
            ':' => Some('：'),
            '"' => Some('＂'),
            '/' => Some('／'),
            '\\' => Some('＼'),
            '|' => Some('｜'),
            '?' => Some('？'),
            '*' => Some('＊'),
            _ => Some(c),
        })
        .collect();
    let mut stem = mapped.trim_end_matches(['.', ' ']).to_owned();
    // 即使带扩展名也是保留设备名。下划线应加在第一个点前面。
    let head = stem.split('.').next().unwrap_or("");
    let reserved = is_reserved_windows_name(head);
    if reserved {
        stem.insert(head.len(), '_');
    }
    stem
}

pub(crate) fn is_reserved_windows_name(name: &str) -> bool {
    let head = name.split('.').next().unwrap_or("").trim_end_matches(' ');
    let upper = head.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && matches!(upper.as_bytes()[3], b'1'..=b'9'))
}

/// 用于应用层的 NFC + 不区分大小写比较。
/// 这不是 Windows 文件系统对所有 Unicode 名称的精确等价关系。
pub fn comparison_key(name: &str) -> String {
    name.nfc().default_case_fold().nfc().collect()
}

/// 绝对路径长度超过 240 个 UTF-16 单元时建议提醒，不在此处阻止。
pub fn should_warn_path_length(path: &str) -> bool {
    path.encode_utf16().count() > 240
}

/// 解析 `NN-显示名`；位宽 2–4，名称非空。
pub fn parse_numbered_stem(stem: &str) -> Option<(u16, &str)> {
    let (digits, name) = stem.split_once('-')?;
    if !(2..=4).contains(&digits.len())
        || !digits.bytes().all(|b| b.is_ascii_digit())
        || name.is_empty()
    {
        return None;
    }
    Some((digits.parse().ok()?, name))
}

/// 生成指定宽度的编号前缀；调用方决定同组的统一宽度。
pub fn numbered_stem(number: u16, width: usize, display_name: &str) -> Result<String> {
    validate_display_name(display_name)?;
    if !(2..=4).contains(&width) || number == 0 || number.to_string().len() > width {
        return Err(Error::InvalidName("编号或编号位数不合法".into()));
    }
    Ok(format!("{number:0width$}-{}", to_file_stem(display_name)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replaces_each_forbidden_character_and_removes_controls() {
        assert_eq!(to_file_stem("<>:\"/\\|?*"), "＜＞：＂／＼｜？＊");
        assert_eq!(to_file_stem("甲\0\u{1f}乙"), "甲乙");
    }
    #[test]
    fn strips_trailing_periods_and_ascii_spaces() {
        assert_eq!(to_file_stem("雨夜. . "), "雨夜");
        assert_eq!(to_file_stem("前 后"), "前 后");
    }
    #[test]
    fn protects_reserved_names_even_with_extensions() {
        for n in ["CON", "prn", "AuX", "nul", "COM1", "com9", "lpt1", "LPT9"] {
            assert_eq!(to_file_stem(n), format!("{n}_"));
            assert_eq!(to_file_stem(&format!("{n}.md")), format!("{n}_.md"));
        }
        assert_eq!(to_file_stem("CON .txt"), "CON _.txt");
        for n in ["COM0", "COM10", "LPT0", "CONSOLE"] {
            assert_eq!(to_file_stem(n), n);
        }
    }
    #[test]
    fn unicode_nfc_and_name_comparison() {
        assert_eq!(to_file_stem("Cafe\u{301}"), "Café");
        assert_eq!(comparison_key("CAFÉ"), comparison_key("Cafe\u{301}"));
        assert_eq!(comparison_key("Straße"), comparison_key("STRASSE"));
        assert_eq!(to_file_stem("中English 😀"), "中English 😀");
    }
    #[test]
    fn empty_and_length_validation() {
        for n in ["", "   ", "...", "\u{1f}"] {
            assert!(validate_display_name(n).is_err());
        }
        assert!(validate_display_name(&"字".repeat(80)).is_ok());
        assert!(validate_display_name(&"字".repeat(81)).is_err());
        assert!(!should_warn_path_length(&"a".repeat(240)));
        assert!(should_warn_path_length(&format!("{}😀", "a".repeat(239))));
    }
    #[test]
    fn numbered_names() {
        assert_eq!(parse_numbered_stem("01-雨夜"), Some((1, "雨夜")));
        assert_eq!(parse_numbered_stem("1234-中-A"), Some((1234, "中-A")));
        for n in ["1-a", "12345-a", "ab-a", "01-", "-a"] {
            assert_eq!(parse_numbered_stem(n), None);
        }
        assert_eq!(numbered_stem(3, 2, "雨夜?").unwrap(), "03-雨夜？");
        assert!(numbered_stem(0, 2, "a").is_err());
        assert!(numbered_stem(100, 2, "a").is_err());
    }
}
