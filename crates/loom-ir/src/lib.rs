//! 与 ONNX 解耦的规范化图 IR。
//!
//! # 为什么需要这一层
//!
//! `loom-onnx` 给的是 `DynamicMessage` —— 忠实、通用，但对上层极难用：
//! 每次读一个字段都要 `get_field_by_name(...).as_i64()`，没有类型保证，
//! 也无法针对"图"这种递归结构做遍历、比较和布局。
//!
//! 本 crate 把 `onnx.ModelProto` **一次性**转成带类型的结构：
//!
//! - 值（tensor name）有稳定的 [`ValueId`]；
//! - 节点有稳定的 [`NodeId`]，并预先解析好输入/输出边；
//! - 属性被规范化为 [`AttributeValue`]，未知属性类型也能原样保留；
//! - 子图（If/Loop/Scan）作为嵌套的 [`Graph`] 递归展开。
//!
//! # 关键设计取舍
//!
//! **IR 是只读快照，不是编辑模型。** 编辑走 `loom-onnx` 的 `DynamicMessage`
//! （将来由 `loom-edit` 提供语义化编辑 API），改完重新构建 IR。
//! 这样避免了"两套可变状态互相同步"这个经典的 bug 温床。
//!
//! **保留原始索引。** 每个 [`Node`] 记住自己在原图 `node` repeated 字段里的下标
//! （[`Node::index`]），这样 diff 结果能指回原始位置，前端也能按原顺序展示。

pub mod attribute;
pub mod graph;
pub mod value;

pub use attribute::{Attribute, AttributeValue};
pub use graph::{Edge, Graph, GraphIssue, GraphScope, Node, NodeId, Value, ValueId, ValueRole};
pub use value::{ValueType, ValueTypeKind};

use thiserror::Error;

/// `loom-ir` 的错误。
#[derive(Debug, Error)]
pub enum Error {
    /// 来自 `loom-onnx` 的错误。
    #[error(transparent)]
    Onnx(#[from] loom_onnx::Error),

    /// IR 构建失败：结构性缺陷（例如节点引用了不存在的输入）。
    ///
    /// 这类错误**不阻断加载**（见 [`Graph::from_model`] 的说明），
    /// 但会记录在图里供前端提示。
    #[error("malformed graph: {0}")]
    Malformed(String),
}

/// `loom-ir` 的结果类型。
pub type Result<T> = std::result::Result<T, Error>;
