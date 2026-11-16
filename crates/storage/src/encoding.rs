//! 只分析已读取的字节，不读取或修改文件；不猜测未知编码。

/// 检测到的换行风格；无换行时默认 LF。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineEnding {
    Lf,
    Crlf,
}

/// 非 UTF-8 的内容一律只读。未知编码不做有损解码。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedText {
    pub text: Option<String>,
    pub encoding: &'static str,
    pub has_bom: bool,
    pub line_ending: LineEnding,
    pub read_only: bool,
}

pub fn detect_text(bytes: &[u8]) -> DetectedText {
    let bom = bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    let body = if bom { &bytes[3..] } else { bytes };
    // 含 NUL 的数据可能是无 BOM 的 UTF-16 或二进制，保守拒绝编辑。
    if !body.contains(&0) {
        if let Ok(text) = std::str::from_utf8(body) {
            let crlf = text
                .as_bytes()
                .windows(2)
                .filter(|pair| *pair == b"\r\n")
                .count();
            let lf = text.as_bytes().iter().filter(|&&b| b == b'\n').count() - crlf;
            return DetectedText {
                text: Some(text.to_owned()),
                encoding: "UTF-8",
                has_bom: bom,
                line_ending: if crlf > lf {
                    LineEnding::Crlf
                } else {
                    LineEnding::Lf
                },
                read_only: false,
            };
        }
    }
    DetectedText {
        text: None,
        encoding: "未知",
        has_bom: false,
        line_ending: LineEnding::Lf,
        read_only: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn utf8_bom_and_line_endings() {
        let bytes = b"\xef\xbb\xbfhello\r\nworld\r\n";
        let result = detect_text(bytes);
        assert_eq!(result.text.as_deref(), Some("hello\r\nworld\r\n"));
        assert!(result.has_bom && !result.read_only);
        assert_eq!(result.line_ending, LineEnding::Crlf);
    }
    #[test]
    fn unknown_encoding_cannot_be_edited() {
        let result = detect_text(&[0xd6, 0xd0, 0xce, 0xc4]);
        assert!(result.read_only);
        assert_eq!(result.text, None);
    }
    #[test]
    fn utf16_without_bom_is_not_mistaken_for_utf8() {
        assert!(detect_text(&[b'A', 0, b'B', 0]).read_only);
        assert!(detect_text(&[0xff, 0xfe, b'A', 0]).read_only);
    }
    #[test]
    fn mixed_line_endings_use_majority() {
        assert_eq!(detect_text(b"a\r\nb\nc\r\n").line_ending, LineEnding::Crlf);
        assert_eq!(detect_text(b"a\r\nb\nc\n").line_ending, LineEnding::Lf);
    }
}
