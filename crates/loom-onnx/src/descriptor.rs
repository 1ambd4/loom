//! 嵌入式的 ONNX `FileDescriptorSet` 与全局 `DescriptorPool`。
//!
//! 全进程只构建一个 pool：`prost_reflect::DescriptorPool` 构建后不可变、`Clone` 廉价
//! （内部是 `Arc`），因此用 `OnceLock` 缓存，各模块拿 clone 即可。
//!
//! 一旦 pool 构建成功，`MessageDescriptor` 就可以被任意线程共享地使用。

use std::sync::OnceLock;

use prost_reflect::{DescriptorPool, MessageDescriptor};

use crate::{Error, Result};

/// build.rs 编译并嵌入的 `FileDescriptorSet` 字节。
static DESCRIPTOR_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/onnx_descriptor.bin"));

/// 全局 descriptor pool。
static POOL: OnceLock<DescriptorPool> = OnceLock::new();

/// 返回全局 descriptor pool。
///
/// 第一次调用时构建，之后直接返回缓存。构建失败会 panic —— 因为 descriptor 是编译期
/// 从 vendored proto 生成的，运行期损坏只可能是构建产物被破坏，属于不可恢复的程序 bug。
///
/// 需要返回 `Result` 的场合请用 [`try_pool`]。
#[must_use]
pub fn pool() -> &'static DescriptorPool {
    POOL.get_or_init(|| {
        DescriptorPool::decode(DESCRIPTOR_BYTES).unwrap_or_else(|error| {
            panic!("embedded ONNX descriptor is invalid: {error}");
        })
    })
}

/// 返回全局 descriptor pool，构建失败时返回错误而不是 panic。
pub fn try_pool() -> Result<&'static DescriptorPool> {
    if let Some(pool) = POOL.get() {
        return Ok(pool);
    }
    let pool = DescriptorPool::decode(DESCRIPTOR_BYTES)
        .map_err(|error| Error::Descriptor(error.to_string()))?;
    // 竞态下可能有别的线程先 set 成功，此时 get_or_init 的语义等价，直接返回池里那个。
    Ok(POOL.get_or_init(|| pool))
}

/// 按全名取 message descriptor，例如 [`MODEL`]。
///
/// # Panics
///
/// descriptor 里不存在该 message 时 panic —— 常量名写错属于编程错误。
#[must_use]
pub fn message(name: &'static str) -> MessageDescriptor {
    pool()
        .get_message_by_name(name)
        .unwrap_or_else(|| panic!("embedded ONNX descriptor has no message {name}"))
}

/// `onnx.ModelProto`
pub const MODEL: &str = "onnx.ModelProto";
/// `onnx.GraphProto`
pub const GRAPH: &str = "onnx.GraphProto";
/// `onnx.NodeProto`
pub const NODE: &str = "onnx.NodeProto";
/// `onnx.AttributeProto`
pub const ATTRIBUTE: &str = "onnx.AttributeProto";
/// `onnx.TensorProto`
pub const TENSOR: &str = "onnx.TensorProto";
/// `onnx.SparseTensorProto`
pub const SPARSE_TENSOR: &str = "onnx.SparseTensorProto";
/// `onnx.ValueInfoProto`
pub const VALUE_INFO: &str = "onnx.ValueInfoProto";
/// `onnx.TypeProto`
pub const TYPE_PROTO: &str = "onnx.TypeProto";
/// `onnx.TypeProto.Tensor`（`TypeProto` 的 `tensor_type` 分支）
pub const TYPE_PROTO_TENSOR: &str = "onnx.TypeProto.Tensor";
/// `onnx.TensorShapeProto`
pub const TENSOR_SHAPE: &str = "onnx.TensorShapeProto";
/// `onnx.TensorShapeProto.Dimension`
pub const DIMENSION: &str = "onnx.TensorShapeProto.Dimension";
/// `onnx.OperatorSetIdProto`
pub const OPERATOR_SET_ID: &str = "onnx.OperatorSetIdProto";
/// `onnx.StringStringEntryProto`
pub const STRING_STRING_ENTRY: &str = "onnx.StringStringEntryProto";
/// `onnx.FunctionProto`
pub const FUNCTION: &str = "onnx.FunctionProto";

/// 返回 `onnx.ModelProto` 的 descriptor。
#[must_use]
pub fn model_descriptor() -> MessageDescriptor {
    message(MODEL)
}

/// 返回 `onnx.GraphProto` 的 descriptor。
#[must_use]
pub fn graph_descriptor() -> MessageDescriptor {
    message(GRAPH)
}

/// 返回 `onnx.NodeProto` 的 descriptor。
#[must_use]
pub fn node_descriptor() -> MessageDescriptor {
    message(NODE)
}

/// 返回 `onnx.AttributeProto` 的 descriptor。
#[must_use]
pub fn attribute_descriptor() -> MessageDescriptor {
    message(ATTRIBUTE)
}

/// 返回 `onnx.TensorProto` 的 descriptor。
#[must_use]
pub fn tensor_descriptor() -> MessageDescriptor {
    message(TENSOR)
}

/// 返回 `onnx.ValueInfoProto` 的 descriptor。
#[must_use]
pub fn value_info_descriptor() -> MessageDescriptor {
    message(VALUE_INFO)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pool_builds_and_exposes_model_proto() {
        let descriptor = model_descriptor();
        assert_eq!(descriptor.full_name(), MODEL);
        // ModelProto 的 graph 字段号是 7，这条断言同时保护 "proto 被换掉" 的意外。
        let graph = descriptor.get_field_by_name("graph").expect("graph field");
        assert_eq!(graph.number(), 7);
    }

    #[test]
    fn descriptor_covers_all_core_messages() {
        let pool = pool();
        for name in [
            MODEL,
            GRAPH,
            NODE,
            ATTRIBUTE,
            TENSOR,
            SPARSE_TENSOR,
            VALUE_INFO,
            TYPE_PROTO,
            TENSOR_SHAPE,
            DIMENSION,
            OPERATOR_SET_ID,
            STRING_STRING_ENTRY,
            FUNCTION,
        ] {
            assert!(
                pool.get_message_by_name(name).is_some(),
                "missing message {name}"
            );
        }
    }

    #[test]
    fn graph_proto_field_numbers_are_stable() {
        // 这些字段号是 ONNX 规范的一部分，永远不能在将来变化。
        let graph = graph_descriptor();
        let expect = [
            ("node", 1),
            ("name", 2),
            ("initializer", 5),
            ("doc_string", 10),
            ("input", 11),
            ("output", 12),
            ("value_info", 13),
            ("quantization_annotation", 14),
            ("sparse_initializer", 15),
            ("metadata_props", 16),
        ];
        for (field, number) in expect {
            let descriptor = graph
                .get_field_by_name(field)
                .unwrap_or_else(|| panic!("graph has no field {field}"));
            assert_eq!(descriptor.number(), number, "field {field} number changed");
        }
    }

    #[test]
    fn tensor_proto_field_numbers_are_stable() {
        let tensor = tensor_descriptor();
        let expect = [
            ("dims", 1),
            ("data_type", 2),
            ("segment", 3),
            ("float_data", 4),
            ("int32_data", 5),
            ("string_data", 6),
            ("int64_data", 7),
            ("name", 8),
            ("raw_data", 9),
            ("double_data", 10),
            ("uint64_data", 11),
            ("doc_string", 12),
            ("external_data", 13),
            ("data_location", 14),
            ("metadata_props", 16),
        ];
        for (field, number) in expect {
            let descriptor = tensor
                .get_field_by_name(field)
                .unwrap_or_else(|| panic!("tensor has no field {field}"));
            assert_eq!(descriptor.number(), number, "field {field} number changed");
        }
    }
}
