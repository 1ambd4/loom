//! 错误类型。
//!
//! 分层原则：这里只定义**本 crate 能产生的**错误；上层（`loom-ir` / `loom-diff`）
//! 用自己的错误类型包装，避免一个巨型错误枚举。

use std::path::PathBuf;

/// `loom-onnx` 的结果类型。
pub type Result<T> = std::result::Result<T, Error>;

/// `loom-onnx` 的错误。
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// 读取模型文件失败。
    #[error("failed to read model file {path}: {source}")]
    ReadFile {
        /// 出问题的路径。
        path: PathBuf,
        /// 底层 IO 错误。
        #[source]
        source: std::io::Error,
    },

    /// 字节不是合法的 ONNX protobuf。
    #[error("failed to decode ONNX model: {0}")]
    Decode(String),

    /// 内嵌 descriptor 损坏（属于构建期问题，正常不该出现）。
    #[error("embedded ONNX descriptor is invalid: {0}")]
    Descriptor(String),

    /// 模型缺少必需的 `graph` 字段。
    #[error("model has no graph")]
    MissingGraph,

    /// 访问一个 descriptor 里不存在的字段。
    ///
    /// 这**不是**"模型里没这个字段"，而是"当前 descriptor 不认识这个字段"，
    /// 属于编程错误或 descriptor 版本过旧。
    #[error("field {field:?} does not exist on message {message:?}")]
    UnknownField {
        /// message 全名，如 `onnx.ModelProto`。
        message: &'static str,
        /// 字段名。
        field: String,
    },
}
