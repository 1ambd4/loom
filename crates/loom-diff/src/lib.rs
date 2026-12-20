//! 两张图之间的结构化差异与共享布局。
//!
//! v1 的目标（已和用户确认）：**只比较结构**，不比 initializer 的数值。
//!
//! # 模块
//!
//! - [`signature`]：节点签名（FNV-1a，跨版本稳定）。
//! - [`diff`]：节点配对与差异结果。

mod defaults;
pub mod diff;
pub mod signature;

pub use diff::{
    diff, AttributeChange, Diff, DiffCounts, InputChange, MatchMethod, NodeChange, NodePair,
    NodeStatus, Side, ValueChange,
};
pub use signature::{NodeSignatures, ValueKind};
