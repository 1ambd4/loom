use std::path::PathBuf;

use loom_view::profile::{ProfileError, ProfileTrace};

use crate::error::CommandError;

/// 读取并解析用户选择的 ORT/Chrome trace，返回界面所需的事件。
#[tauri::command]
pub async fn read_profile(path: PathBuf) -> Result<ProfileTrace, CommandError> {
    tauri::async_runtime::spawn_blocking(move || ProfileTrace::from_path(path))
        .await
        .map_err(|error| CommandError::new("internal", error.to_string()))?
        .map_err(|error| {
            let (kind, code) = match error {
                ProfileError::Io(_) | ProfileError::Utf8(_) => {
                    return CommandError::new("io", error.to_string());
                }
                ProfileError::Json(_) => ("parse", "invalidJson"),
                ProfileError::InvalidTrace => ("malformed", "invalidTrace"),
                ProfileError::NoTimedEvents => ("malformed", "noTimedEvents"),
            };
            CommandError::with_code(kind, code, error.to_string())
        })
}
