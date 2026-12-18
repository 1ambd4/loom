//! 命令层统一错误。
//!
//! Tauri 命令要求 `Result<T, E>` 里的 `E: Serialize`。内部错误（`loom-onnx` /
//! `loom-ir` / `loom-view` 各自的 error enum）语义不同，前端只需要一个能展示的
//! 字符串 + 一个可判别的种类，所以这里拍平成 [`CommandError`]。

use serde::Serialize;

/// 命令返回给前端的错误。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    /// 机器可读的种类：`io` / `parse` / `malformed` / `internal`。
    pub kind: String,
    /// Optional message code for localized UI copy.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<&'static str>,
    /// Original diagnostic detail from the backend or platform.
    pub message: String,
}

impl CommandError {
    /// 构造一个错误。
    pub fn new(kind: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            code: None,
            message: message.into(),
        }
    }

    pub fn with_code(
        kind: impl Into<String>,
        code: &'static str,
        detail: impl Into<String>,
    ) -> Self {
        Self {
            code: Some(code),
            ..Self::new(kind, detail)
        }
    }

    fn io(source: &std::io::Error) -> Self {
        Self::new("io", source.to_string())
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.kind, self.message)
    }
}

impl std::error::Error for CommandError {}

impl From<loom_onnx::Error> for CommandError {
    fn from(source: loom_onnx::Error) -> Self {
        let kind = match &source {
            loom_onnx::Error::ReadFile { .. } => "io",
            _ => "parse",
        };
        Self::new(kind, source.to_string())
    }
}

impl From<loom_ir::Error> for CommandError {
    fn from(source: loom_ir::Error) -> Self {
        Self::new("malformed", source.to_string())
    }
}

impl From<loom_view::Error> for CommandError {
    fn from(source: loom_view::Error) -> Self {
        // loom_view 的错误是 loom_ir / loom_onnx 的透传，保持同样的分类。
        match source {
            loom_view::Error::Ir(inner) => inner.into(),
            loom_view::Error::Onnx(inner) => inner.into(),
        }
    }
}

impl From<std::io::Error> for CommandError {
    fn from(source: std::io::Error) -> Self {
        Self::io(&source)
    }
}
