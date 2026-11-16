//! 只分析已读取的字节，不读取或修改文件；非 UTF-8 猜测仅供只读预览。
//! 带 BOM 的 UTF-16 可无损解码供预览，但仍为只读。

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

fn line_ending(text: &str) -> LineEnding {
    let crlf = text
        .as_bytes()
        .windows(2)
        .filter(|pair| *pair == b"\r\n")
        .count();
    let lf = text.as_bytes().iter().filter(|&&b| b == b'\n').count() - crlf;
    if crlf > lf {
        LineEnding::Crlf
    } else {
        LineEnding::Lf
    }
}

pub fn detect_text(bytes: &[u8]) -> DetectedText {
    let utf16 = if bytes.starts_with(&[0xff, 0xfe]) {
        Some(("UTF-16LE", true))
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        Some(("UTF-16BE", false))
    } else {
        None
    };
    if let Some((encoding, little_endian)) = utf16 {
        let body = &bytes[2..];
        let text = if body.len() % 2 == 0 {
            let units: Vec<u16> = body
                .chunks_exact(2)
                .map(|pair| {
                    if little_endian {
                        u16::from_le_bytes([pair[0], pair[1]])
                    } else {
                        u16::from_be_bytes([pair[0], pair[1]])
                    }
                })
                .collect();
            String::from_utf16(&units)
                .ok()
                .filter(|text| !text.contains('\0'))
        } else {
            None
        };
        return DetectedText {
            line_ending: text.as_deref().map(line_ending).unwrap_or(LineEnding::Lf),
            text,
            encoding,
            has_bom: true,
            read_only: true,
        };
    }
    let bom = bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    let body = if bom { &bytes[3..] } else { bytes };
    // 含 NUL 的数据可能是无 BOM 的 UTF-16 或二进制，保守拒绝编辑。
    if !body.contains(&0) {
        if let Ok(text) = std::str::from_utf8(body) {
            return DetectedText {
                text: Some(text.to_owned()),
                encoding: "UTF-8",
                has_bom: bom,
                line_ending: line_ending(text),
                read_only: false,
            };
        }
    }
    // 检测仅提供只读预览；猜测不是事实，永远不因此自动写回原文件。
    if !bytes.contains(&0) {
        let mut detector = chardetng::EncodingDetector::new();
        detector.feed(bytes, true);
        let encoding = detector.guess(None, true);
        let (decoded, had_errors) = encoding.decode_without_bom_handling(bytes);
        if !had_errors && !decoded.contains('\0') {
            return DetectedText {
                line_ending: line_ending(&decoded),
                text: Some(decoded.into_owned()),
                encoding: encoding.name(),
                has_bom: false,
                read_only: true,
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
        // 非 UTF-8 的猜测结果永远只读。
    }
    #[test]
    fn chinese_legacy_encoding_is_read_only() {
        let original = "这是一本中文小说的开头。雨落在窗外，作者坐下来写作。".repeat(12);
        let (bytes, _, errors) = encoding_rs::GBK.encode(&original);
        assert!(!errors);
        let result = detect_text(&bytes);
        assert!(result.read_only);
        assert_eq!(result.encoding, "GBK");
        assert_eq!(result.text.as_deref(), Some(original.as_str()));
    }
    #[test]
    fn utf16_without_bom_is_not_mistaken_for_utf8() {
        assert!(detect_text(&[b'A', 0, b'B', 0]).read_only);
        assert!(detect_text(&[0xff, 0xfe, b'A', 0]).read_only);
    }
    #[test]
    fn bom_utf16_is_decoded_losslessly_for_read_only_preview() {
        for little in [true, false] {
            let mut bytes = if little {
                vec![0xff, 0xfe]
            } else {
                vec![0xfe, 0xff]
            };
            for unit in "中文😀\r\n第二行\r\n".encode_utf16() {
                bytes.extend(if little {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
            let before = bytes.clone();
            let result = detect_text(&bytes);
            assert_eq!(result.text.as_deref(), Some("中文😀\r\n第二行\r\n"));
            assert_eq!(
                result.encoding,
                if little { "UTF-16LE" } else { "UTF-16BE" }
            );
            assert!(result.has_bom && result.read_only);
            assert_eq!(result.line_ending, LineEnding::Crlf);
            assert_eq!(bytes, before);
        }
    }
    #[test]
    fn malformed_utf16_is_never_lossily_decoded() {
        for bytes in [
            &[0xff, 0xfe, 0x41][..],
            &[0xff, 0xfe, 0x00, 0xd8][..],
            &[0xfe, 0xff, 0x00, 0x00][..],
        ] {
            let result = detect_text(bytes);
            assert!(result.read_only && result.has_bom);
            assert_eq!(result.text, None);
        }
    }
    #[test]
    fn mixed_line_endings_use_majority() {
        assert_eq!(detect_text(b"a\r\nb\nc\r\n").line_ending, LineEnding::Crlf);
        assert_eq!(detect_text(b"a\r\nb\nc\n").line_ending, LineEnding::Lf);
    }
}
