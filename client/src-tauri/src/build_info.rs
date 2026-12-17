//! 编译期注入的版本信息。
//!
//! 值来自 `build.rs`（`LOOM_BUILD_VERSION`、`LOOM_COMMIT_HASH`）或 Cargo 自身
//! （`CARGO_PKG_VERSION`），前端不解析版本号，只原样展示。

/// 构建时的 git commit 短哈希；没有 git 元数据时为 `unknown`。
#[must_use]
pub fn commit_hash() -> &'static str {
    env!("LOOM_COMMIT_HASH")
}

/// Cargo 包版本（`Cargo.toml` 的 `version`）。
#[must_use]
pub fn package_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// 展示用版本：release 构建带 git describe 后缀，dev 构建为 `<version>-dev`。
#[must_use]
pub fn display_version() -> &'static str {
    match option_env!("LOOM_BUILD_VERSION") {
        Some(value) if !value.is_empty() => value,
        _ => concat!(env!("CARGO_PKG_VERSION"), "-dev"),
    }
}

/// 发布渠道：`dev` / `release`。
#[must_use]
pub fn channel() -> &'static str {
    match option_env!("LOOM_BUILD_CHANNEL") {
        Some(value) if !value.is_empty() => value,
        _ => "dev",
    }
}
