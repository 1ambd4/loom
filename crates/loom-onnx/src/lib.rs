//! ONNX 协议访问层。
//!
//! 设计要点（见 `doc/design/01-architecture.md`）：
//!
//! - **不做"每个版本一套 Rust 结构体"**。ONNX 用 protobuf，字段号永不复用、只做 append，
//!   所以一份最新 descriptor + `DynamicMessage` 就能读任意历史版本。
//! - **descriptor 由 build.rs 用 protox 编译并嵌入二进制**，运行期不读 .proto 文件、
//!   不依赖 `protoc`。
//! - **原始字节永远保留**。未编辑的模型原样回写，避免 proto3 规范化带来的字节漂移
//!   （实测：300 个真实模型中 239 个重编码后字节会变，但 300/300 一次往返后幂等）。

pub mod descriptor;
pub mod error;
pub mod fields;
pub mod model;
pub mod opset_meta;
pub mod tensor;

pub use error::{Error, Result};
pub use model::Model;

/// 本 crate 内嵌 descriptor 对应的 ONNX 版本。
///
/// 这个值必须和 `proto/onnx.proto3` 的出处一致；升级 proto 时同步改这里。
/// 记录它是为了让"用哪个版本的 schema 解析"这件事在运行期可观测，
/// 而不是隐式地散落在代码里。
pub const DESCRIPTOR_ONNX_VERSION: &str = "1.23.2";
