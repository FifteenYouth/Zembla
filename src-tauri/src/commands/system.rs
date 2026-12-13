//! 系统类命令：连通性检查、日志写入。

use crate::{
    error::{AppError, ErrorCode},
    state::WorkServices,
};
use tauri::{AppHandle, State};

#[tauri::command]
#[specta::specta]
pub async fn settings_get_theme(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<Option<String>, AppError> {
    let store = super::work::settings(&app, &services)?;
    tauri::async_runtime::spawn_blocking(move || store.theme())
        .await
        .map_err(|err| {
            AppError::new(ErrorCode::Internal, "无法读取配色。").with_detail(err.to_string())
        })?
        .map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn settings_set_theme(
    app: AppHandle,
    services: State<'_, WorkServices>,
    theme: String,
) -> Result<(), AppError> {
    if !matches!(
        theme.as_str(),
        "apricot" | "bamboo" | "glacier" | "ember" | "lagoon" | "iris"
    ) {
        return Err(AppError::new(ErrorCode::Parse, "未知的配色方案。"));
    }
    let store = super::work::settings(&app, &services)?;
    tauri::async_runtime::spawn_blocking(move || store.set_theme(&theme))
        .await
        .map_err(|err| {
            AppError::new(ErrorCode::Internal, "无法保存配色。").with_detail(err.to_string())
        })?
        .map_err(Into::into)
}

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
