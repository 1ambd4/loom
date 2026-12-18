//! 渲染视图层（DTO）：把 `loom-ir` 的 [`Graph`] 与 `loom-diff` 的 [`Diff`]
//! 转成前端可以直接消费的 JSON。
//!
//! # 分层
//!
//! ```text
//! loom-onnx   DynamicMessage（proto 保真）
//!    ↓
//! loom-ir     Graph / Node / Value / Attribute（规范化、只读）
//!    ↓
//! loom-diff   Diff / NodePair / NodeChange（配对与差异）
//!    ↓
//! loom-view   GraphView / DiffView（camelCase JSON、已排好序、可直接画）
//! ```
//!
//! 配色分类与配对由后端计算，模型中的值会转换成可直接绘制的表示。
//! 需要本地化的界面文案（如元信息差异）由前端根据结构化数据生成。
//!
//! # 为什么单独一层
//!
//! 内部类型（`NodeId(u32)`、`AttributeValue` 枚举）随便重构，只要 DTO 不变，
//! 前端就不受影响。代价是这里有一份手写的映射代码，必须和
//! `client/src/types/loom.ts` 逐字段对齐。

pub mod category;
pub mod dto;
pub mod op_inputs;
pub mod profile;
pub mod view;

pub use dto::*;
pub use view::*;

/// `loom-view` 的错误。
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// 来自 `loom-ir` 的错误（模型解析失败等）。
    #[error(transparent)]
    Ir(#[from] loom_ir::Error),

    /// 来自 `loom-onnx` 的错误。
    #[error(transparent)]
    Onnx(#[from] loom_onnx::Error),
}

/// `loom-view` 的结果类型。
pub type Result<T> = std::result::Result<T, Error>;
