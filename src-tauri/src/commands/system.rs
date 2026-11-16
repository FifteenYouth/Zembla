//! 系统类命令：连通性检查、日志写入。

use crate::error::AppError;

/// 连通性检查，用于验证前后端 IPC 通路。
///
/// T0.2 的验收命令：前端调用它并显示返回值，确认 tauri-specta 生成的类型
/// 与 Rust 侧一致。
#[tauri::command]
#[specta::specta]
pub async fn ping(name: String) -> Result<String, AppError> {
    Ok(format!("pong, {name}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn ping_returns_pong_with_name() {
        let got = ping("微火".to_string()).await.unwrap();
        assert_eq!(got, "pong, 微火");
    }
}
