//! 模型加载：一次读盘，之后所有访问都走内存。
//!
//! # 为什么同时保留"原始字节"和"解码后的 message"
//!
//! 这两份数据解决的是不同的问题，缺一不可：
//!
//! - **原始字节**：保真写入的唯一来源。实测 300 个真实模型中 239 个经
//!   `DynamicMessage::decode → encode` 后字节会变（proto3 丢弃显式默认值等），
//!   但第二次往返就稳定了 —— 说明是确定性的规范化，不是数据丢失。
//!   只要模型**没被编辑**，回写就必须用这些原始字节，否则"打开再保存"会改动用户文件。
//! - **解码后的 message**：所有查询、结构遍历、diff 都在它上面做，避免反复解析。
//!
//! 原始字节与解码结果仍同时保留。以 Bytes 解码时，Protobuf 的 bytes 字段
//! （包括 raw_data 权重）可以引用原始缓冲区；typed_data 等字段仍需解码和分配。

use std::path::{Path, PathBuf};

use prost::{bytes::Bytes, Message as _};
use prost_reflect::{DynamicMessage, MessageDescriptor};
use serde::Serialize;

use crate::descriptor;
use crate::error::{Error, Result};
use crate::opset_meta::OpsetSet;
use crate::tensor::get_entries;

/// 模型从哪来。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ModelOrigin {
    /// 从文件加载。
    File {
        /// 文件路径（UTF-8 化后的展示形式）。
        path: PathBuf,
        /// 文件字节数。
        size: u64,
    },
    /// 从内存字节加载（测试、粘贴、以及将来的编辑结果）。
    Memory {
        /// 字节数。
        size: u64,
    },
}

/// 一个已加载的 ONNX 模型。
///
/// 创建后 `proto` 可以被修改（编辑功能会用到），但本类型的查询方法始终反映当前状态。
pub struct Model {
    origin: ModelOrigin,
    /// 磁盘上的原始字节。**只读**，用于未修改时的保真回写。
    raw: Bytes,
    /// 解码后的 `onnx.ModelProto`。
    proto: DynamicMessage,
    /// `proto` 是否被修改过。决定 [`Model::serialize`] 走哪条路径。
    dirty: bool,
}

impl std::fmt::Debug for Model {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // 不打印 bytes / proto：可能是几百 MB，Debug 输出会毁掉日志。
        f.debug_struct("Model")
            .field("origin", &self.origin)
            .field("bytes", &self.raw.len())
            .field("ir_version", &self.ir_version())
            .field("dirty", &self.dirty)
            .finish_non_exhaustive()
    }
}

impl Model {
    /// 从文件加载。
    pub fn from_path(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let raw = std::fs::read(path).map_err(|source| Error::ReadFile {
            path: path.to_path_buf(),
            source,
        })?;
        let size = raw.len() as u64;
        let mut model = Self::from_bytes(raw)?;
        model.origin = ModelOrigin::File {
            path: path.to_path_buf(),
            size,
        };
        Ok(model)
    }

    /// 从内存字节加载。字节所有权转移给 `Model`，不复制。
    pub fn from_bytes(raw: Vec<u8>) -> Result<Self> {
        // Decode from an owned buffer so prost can share length-delimited byte fields.
        let raw = Bytes::from(raw);
        let proto = decode_model(raw.clone())?;
        Ok(Self {
            origin: ModelOrigin::Memory {
                size: raw.len() as u64,
            },
            raw,
            proto,
            dirty: false,
        })
    }

    /// 模型来源。
    #[must_use]
    pub fn origin(&self) -> &ModelOrigin {
        &self.origin
    }

    /// 原始字节（未修改时的保真来源）。
    ///
    /// 注意：`Model` 被编辑过之后，这里返回的仍然是**加载时**的字节。
    /// 要拿当前状态的序列化结果请用 [`Model::serialize`]。
    #[must_use]
    pub fn raw_bytes(&self) -> &[u8] {
        &self.raw
    }

    /// 当前状态的字节表示。
    ///
    /// - 未编辑：返回原始字节，**逐字节等于输入文件**。
    /// - 已编辑：重新序列化。此时会经历 proto3 规范化（显式默认值被丢弃、
    ///   repeated 顺序保持但 map 顺序不保证），因此**不保证与原文件字节对齐** ——
    ///   这一点是用户明确接受的设计取舍。
    pub fn serialize(&self) -> Vec<u8> {
        if self.dirty {
            self.proto.encode_to_vec()
        } else {
            self.raw.to_vec()
        }
    }

    /// 当前状态的字节数。
    #[must_use]
    pub fn serialized_len(&self) -> usize {
        if self.dirty {
            self.proto.encoded_len()
        } else {
            self.raw.len()
        }
    }

    /// `proto` 是否被修改过。
    #[must_use]
    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    /// 标记模型已被修改。
    ///
    /// 编辑 API 在写字段后必须调用它，否则 [`Model::serialize`] 会继续返回旧字节。
    pub fn mark_dirty(&mut self) {
        self.dirty = true;
    }

    /// 内部的 `onnx.ModelProto` 动态消息。
    pub fn proto(&self) -> &DynamicMessage {
        &self.proto
    }

    /// 内部的 `onnx.ModelProto` 动态消息（可变）。调用方改完后**必须** mark_dirty。
    pub fn proto_mut(&mut self) -> &mut DynamicMessage {
        &mut self.proto
    }

    /// `ModelProto` 的 descriptor。
    #[must_use]
    pub fn descriptor(&self) -> MessageDescriptor {
        descriptor::model_descriptor()
    }

    // -----------------------------------------------------------------
    // 顶层字段
    // -----------------------------------------------------------------

    /// `ir_version`。缺失时为 0（IR 3 及更早的模型可能不写这个字段）。
    #[must_use]
    pub fn ir_version(&self) -> i64 {
        crate::tensor::get_i64(&self.proto, "ir_version")
    }

    /// `producer_name`。
    #[must_use]
    pub fn producer_name(&self) -> String {
        crate::tensor::get_string(&self.proto, "producer_name")
    }

    /// `producer_version`。
    #[must_use]
    pub fn producer_version(&self) -> String {
        crate::tensor::get_string(&self.proto, "producer_version")
    }

    /// `domain`。
    #[must_use]
    pub fn domain(&self) -> String {
        crate::tensor::get_string(&self.proto, "domain")
    }

    /// `model_version`。注意这是 ONNX 规范的**模型版本**字段，
    /// 不是 IR 版本，也不是 opset 版本。
    #[must_use]
    pub fn model_version(&self) -> i64 {
        crate::tensor::get_i64(&self.proto, "model_version")
    }

    /// `doc_string`。
    #[must_use]
    pub fn doc_string(&self) -> String {
        crate::tensor::get_string(&self.proto, "doc_string")
    }

    /// `metadata_props`，保留原始顺序。
    #[must_use]
    pub fn metadata(&self) -> Vec<(String, String)> {
        get_entries(&self.proto, "metadata_props")
    }

    /// opset 导入集合。
    #[must_use]
    pub fn opsets(&self) -> OpsetSet {
        OpsetSet::from_proto(&self.proto)
    }

    #[must_use]
    pub fn has_graph(&self) -> bool {
        self.proto.has_field_by_name("graph")
    }

    /// 借用主图，不复制节点和权重。
    pub fn graph(&self) -> Result<&DynamicMessage> {
        crate::fields::message(&self.proto, "graph").ok_or(Error::MissingGraph)
    }

    pub fn graph_owned(&self) -> Result<DynamicMessage> {
        self.graph().cloned()
    }

    #[must_use]
    pub fn function_count(&self) -> usize {
        crate::fields::list(&self.proto, "functions").len()
    }
}

/// 解码原始字节为 `onnx.ModelProto`。
fn decode_model(raw: Bytes) -> Result<DynamicMessage> {
    let descriptor = descriptor::model_descriptor();
    DynamicMessage::decode(descriptor, raw).map_err(|error| Error::Decode(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minimal_model_bytes(ir_version: i64) -> Vec<u8> {
        // 手工构造一个最小 ModelProto：只有 ir_version 和空的 graph。
        // 用 descriptor 构造而不是手写 wire 字节，避免测试本身写错。
        let model_desc = descriptor::model_descriptor();
        let graph_desc = descriptor::graph_descriptor();
        let graph = DynamicMessage::new(graph_desc);

        let mut model = DynamicMessage::new(model_desc);
        model.set_field_by_name("ir_version", prost_reflect::Value::I64(ir_version));
        model.set_field_by_name("graph", prost_reflect::Value::Message(graph));
        model.encode_to_vec()
    }

    #[test]
    fn loads_minimal_model_from_bytes() {
        let bytes = minimal_model_bytes(7);
        let model = Model::from_bytes(bytes.clone()).expect("decode");
        assert!(model.has_graph());
        assert_eq!(model.graph().unwrap(), &model.graph_owned().unwrap());
        assert_eq!(model.ir_version(), 7);
        assert!(!model.is_dirty());
        // 未编辑时 serialize 必须逐字节等于输入。
        assert_eq!(model.serialize(), bytes);
    }

    #[test]
    fn dirty_model_serializes_current_state() {
        let bytes = minimal_model_bytes(7);
        let mut model = Model::from_bytes(bytes.clone()).expect("decode");
        model.mark_dirty();
        assert!(model.is_dirty());
        // 改 ir_version 后序列化结果应与原始字节不同。
        model
            .proto_mut()
            .set_field_by_name("ir_version", prost_reflect::Value::I64(8));
        let out = model.serialize();
        assert_ne!(out, bytes);
        let reloaded = Model::from_bytes(out).expect("decode");
        assert_eq!(reloaded.ir_version(), 8);
    }

    #[test]
    fn garbage_bytes_fail_cleanly() {
        let error = Model::from_bytes(vec![0xff, 0xff, 0xff]).expect_err("must fail");
        assert!(matches!(error, Error::Decode(_)), "got {error:?}");
    }

    #[test]
    fn empty_bytes_decode_to_empty_model() {
        // protobuf 里空字节是合法的空 message，不应报错。
        let model = Model::from_bytes(Vec::new()).expect("decode");
        assert!(!model.has_graph());
        assert!(matches!(model.graph(), Err(Error::MissingGraph)));
        assert_eq!(model.ir_version(), 0);
        assert!(model.metadata().is_empty());
        assert!(model.opsets().is_empty());
    }
}
