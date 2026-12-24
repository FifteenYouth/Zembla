//! Zembla 的模型请求代理层。
//!
//! **本 crate 是唯一允许发外网请求的地方**（见 `AGENTS.md` 第 3 节）。
//! 它不依赖 `storage` —— 它不碰作品文件。保存的 API Key 只从 Windows 凭据管理器读取，
//! 不回传到界面、不进日志、不进作品文件夹（`AGENTS.md` 第 2 节规则 4）。

mod compatible;
mod credentials;
mod diagnostics;
pub mod error;
pub mod updater;
pub mod web;

pub use compatible::{
    CancelToken, Config, MAX_RESPONSE_BYTES, Provider, RequestOptions, StreamDelta, UsageInfo,
    complete, complete_cancellable, complete_recorded, list_models,
};
pub use credentials::{clear_key, clear_search_key, has_key, save_key};
pub use diagnostics::{CompletionTrace, completion_error_kind};
pub use error::{Error, Result};
pub use updater::{
    DEFAULT_RELEASE_API_URL, MANIFEST_ASSET_NAME, ReleaseManifest, StagedUpdate, UpdateCheckResult,
    check_latest_update, check_latest_update_from, download_and_verify_update, hash_file_blake3,
    is_newer_version, normalize_version, parse_semver, validate_github_url,
    validate_installer_name,
};
pub use web::{
    WebFetchOutput, WebSearchConfig, WebSearchItem, WebSearchOutput, WebSearchProvider,
    has_provider_web_search_key, save_provider_web_search_key, validate_custom_endpoint, web_fetch,
    web_search, web_search_key_required,
};
