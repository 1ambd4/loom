//! 应用内更新：检查、下载、安装。
//!
//! 只使用 Tauri updater 的 Rust API（不向前端开放 updater 插件权限）：
//! - 仅 `release` 渠道允许检查更新；开发构建返回 `unsupported`。
//! - 同一进程内 6 小时节流，`force` 手动检查绕过。
//! - 下载时发 `app-update-event`（started / progress / finished）。
//! - macOS / Linux 安装完成后调用 `app.restart()`；Windows 的 NSIS 安装器会
//!   接管并自行重启（updater 插件在 `install` 内退出当前进程）。

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::UpdaterExt;

use crate::error::CommandError;

const CHECK_INTERVAL_SECS: i64 = 6 * 60 * 60;
const CHECK_TIMEOUT_SECS: u64 = 30;

/// 当前更新状态：待安装的 `Update` 与最近一次检查结果。
#[derive(Default)]
pub struct AppUpdateState {
    pending: Mutex<Option<tauri_plugin_updater::Update>>,
    last_result: Mutex<Option<AppUpdateCheckResult>>,
    last_check_at: Mutex<Option<i64>>,
}

impl AppUpdateState {
    fn store_result(&self, result: AppUpdateCheckResult) {
        if let Ok(mut guard) = self.last_result.lock() {
            *guard = Some(result);
        }
    }

    fn last_result(&self) -> Option<AppUpdateCheckResult> {
        self.last_result.lock().ok().and_then(|guard| guard.clone())
    }

    fn clear_pending(&self) {
        if let Ok(mut guard) = self.pending.lock() {
            *guard = None;
        }
    }

    fn store_pending(&self, update: tauri_plugin_updater::Update) -> Result<(), CommandError> {
        let mut guard = self
            .pending
            .lock()
            .map_err(|_| CommandError::with_code("internal", "update_state", ""))?;
        *guard = Some(update);
        Ok(())
    }

    fn take_pending(&self) -> Result<tauri_plugin_updater::Update, CommandError> {
        self.pending
            .lock()
            .map_err(|_| CommandError::with_code("internal", "update_state", ""))?
            .take()
            .ok_or_else(|| CommandError::with_code("internal", "no_pending_update", ""))
    }

    fn mark_checked(&self, now: i64) {
        if let Ok(mut guard) = self.last_check_at.lock() {
            *guard = Some(now);
        }
    }

    fn last_check_at(&self) -> Option<i64> {
        self.last_check_at.lock().ok().and_then(|guard| *guard)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AppUpdateStatus {
    Unsupported,
    Throttled,
    UpToDate,
    Available,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateCheckResult {
    pub status: AppUpdateStatus,
    pub available: bool,
    pub current_version: String,
    pub version: Option<String>,
    pub body: Option<String>,
    pub date: Option<String>,
    pub reason: Option<String>,
}

impl AppUpdateCheckResult {
    fn base(status: AppUpdateStatus, reason: Option<String>) -> Self {
        Self {
            status,
            available: false,
            current_version: crate::build_info::package_version().to_owned(),
            version: None,
            body: None,
            date: None,
            reason,
        }
    }
}

/// 下载进度事件，前端通过 `listen("app-update-event")` 消费。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum AppUpdateEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        chunk_length: usize,
    },
    Finished,
}

fn should_throttle(last_check_at: Option<i64>, now: i64, force: bool) -> bool {
    if force {
        return false;
    }
    match last_check_at {
        Some(last) => now.saturating_sub(last) < CHECK_INTERVAL_SECS,
        None => false,
    }
}

fn now_unix_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn get_app_update_state(state: State<'_, AppUpdateState>) -> Option<AppUpdateCheckResult> {
    state.last_result()
}

#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    state: State<'_, AppUpdateState>,
    force: bool,
) -> Result<AppUpdateCheckResult, CommandError> {
    let result = check_app_update_inner(&app, state.inner(), force).await;
    match &result {
        Ok(value) => state.store_result(value.clone()),
        Err(error) => state.store_result(AppUpdateCheckResult {
            reason: (!error.message.is_empty()).then(|| error.message.clone()),
            ..AppUpdateCheckResult::base(AppUpdateStatus::Error, None)
        }),
    }
    result
}

async fn check_app_update_inner(
    app: &AppHandle,
    state: &AppUpdateState,
    force: bool,
) -> Result<AppUpdateCheckResult, CommandError> {
    if crate::build_info::channel() != "release" {
        state.clear_pending();
        return Ok(AppUpdateCheckResult::base(
            AppUpdateStatus::Unsupported,
            None,
        ));
    }

    let now = now_unix_secs();
    if should_throttle(state.last_check_at(), now, force) {
        if let Some(previous) = state.last_result() {
            return Ok(previous);
        }
        return Ok(AppUpdateCheckResult::base(AppUpdateStatus::Throttled, None));
    }

    let updater = app
        .updater_builder()
        .timeout(std::time::Duration::from_secs(CHECK_TIMEOUT_SECS))
        .build()
        .map_err(|error| CommandError::with_code("update", "init_updater", error.to_string()))?;

    let update = match updater.check().await {
        Ok(update) => update,
        Err(error) => {
            state.mark_checked(now);
            return Ok(AppUpdateCheckResult::base(
                AppUpdateStatus::Error,
                Some(error.to_string()),
            ));
        }
    };
    state.mark_checked(now);

    let Some(update) = update else {
        state.clear_pending();
        return Ok(AppUpdateCheckResult::base(AppUpdateStatus::UpToDate, None));
    };

    let result = AppUpdateCheckResult {
        status: AppUpdateStatus::Available,
        available: true,
        current_version: update.current_version.clone(),
        version: Some(update.version.clone()),
        body: update.body.clone(),
        date: update.date.map(|date| date.to_string()),
        reason: None,
    };
    state.store_pending(update)?;
    Ok(result)
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, AppUpdateState>,
) -> Result<bool, CommandError> {
    let update = state.take_pending()?;
    // 下载或安装失败时把待安装更新放回状态，允许用户直接重试。
    let retry_update = update.clone();

    let app_for_started = app.clone();
    let app_for_progress = app.clone();
    let app_for_finished = app.clone();
    let mut started = false;
    let bytes = match update
        .download(
            move |chunk_length, content_length| {
                if !started {
                    let _ = app_for_started.emit(
                        "app-update-event",
                        AppUpdateEvent::Started { content_length },
                    );
                    started = true;
                }
                let _ = app_for_progress.emit(
                    "app-update-event",
                    AppUpdateEvent::Progress { chunk_length },
                );
            },
            move || {
                let _ = app_for_finished.emit("app-update-event", AppUpdateEvent::Finished);
            },
        )
        .await
    {
        Ok(bytes) => bytes,
        Err(error) => {
            let _ = state.store_pending(retry_update);
            return Err(CommandError::with_code(
                "update",
                "download_update",
                error.to_string(),
            ));
        }
    };

    if let Err(error) = update.install(bytes) {
        let _ = state.store_pending(retry_update);
        return Err(CommandError::with_code(
            "update",
            "install_update",
            error.to_string(),
        ));
    }

    // macOS / Linux：安装完成后自行重启；Windows 的 NSIS 安装器会接管并重启。
    #[cfg(not(target_os = "windows"))]
    {
        app.restart();
    }

    #[cfg(target_os = "windows")]
    {
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn throttle_respects_force_and_interval() {
        let now = 1_000_000;
        assert!(!should_throttle(None, now, false));
        assert!(should_throttle(Some(now - 60), now, false));
        assert!(!should_throttle(Some(now - 60), now, true));
        assert!(!should_throttle(
            Some(now - CHECK_INTERVAL_SECS),
            now,
            false
        ));
        assert!(should_throttle(
            Some(now - CHECK_INTERVAL_SECS + 1),
            now,
            false
        ));
    }

    #[test]
    fn installing_without_pending_update_is_error() {
        let state = AppUpdateState::default();
        let error = match state.take_pending() {
            Ok(_) => panic!("expected missing pending update error"),
            Err(error) => error,
        };
        assert_eq!(error.kind, "internal");
    }

    #[test]
    fn available_result_serializes_camel_case_fields() {
        let value = serde_json::to_value(AppUpdateCheckResult {
            status: AppUpdateStatus::Available,
            available: true,
            current_version: "0.1.0".to_string(),
            version: Some("0.2.0".to_string()),
            body: Some("notes".to_string()),
            date: None,
            reason: None,
        })
        .expect("serialize");
        assert_eq!(value["status"], "available");
        assert_eq!(value["currentVersion"], "0.1.0");
        assert_eq!(value["version"], "0.2.0");
        assert!(value.get("current_version").is_none());
        assert_eq!(
            serde_json::to_value(AppUpdateStatus::UpToDate).expect("serialize"),
            "upToDate"
        );
    }

    #[test]
    fn events_serialize_for_frontend_contract() {
        let started = serde_json::to_value(AppUpdateEvent::Started {
            content_length: Some(1024),
        })
        .expect("serialize");
        assert_eq!(started["event"], "started");
        assert_eq!(started["data"]["contentLength"], 1024);

        let progress = serde_json::to_value(AppUpdateEvent::Progress { chunk_length: 512 })
            .expect("serialize");
        assert_eq!(progress["event"], "progress");
        assert_eq!(progress["data"]["chunkLength"], 512);

        let finished = serde_json::to_value(AppUpdateEvent::Finished).expect("serialize");
        assert_eq!(finished["event"], "finished");
    }
}
