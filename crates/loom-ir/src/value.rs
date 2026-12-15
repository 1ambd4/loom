//! 值与类型：图中每个被命名的 tensor 及其静态类型信息。

pub use crate::graph::ValueId;
use loom_onnx::fields::message;

use prost_reflect::{DynamicMessage, ReflectMessage};
use serde::Serialize;

use loom_onnx::tensor::{shape_from_proto, DataType, Dimension};

/// 值的类型种类。
///
/// ONNX 的 `TypeProto` 是 oneof，未来还会加新分支（`opaque_type` 已在 proto 里）
/// 所以非穷举。**只做展示需要的字段**，不做完备的类型系统。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ValueTypeKind {
    /// 稠密张量。
    Tensor {
        /// 元素类型。
        elem_type: DataType,
        /// 形状；`None` 表示类型里没有 shape 信息（完全未知）。
        shape: Option<Vec<Dimension>>,
    },
    /// 序列。
    Sequence {
        /// 元素类型。
        elem: Box<ValueTypeKind>,
    },
    /// 映射。
    Map {
        /// key 类型；ONNX 只允许整型与 string 作 key。
        key_type: DataType,
        /// value 类型。
        value_type: Box<ValueTypeKind>,
    },
    /// 可选值。
    Optional {
        /// 内层类型。
        inner: Box<ValueTypeKind>,
    },
    /// 稀疏张量。
    SparseTensor {
        /// 元素类型。
        elem_type: DataType,
        /// 形状。
        shape: Option<Vec<Dimension>>,
    },
    /// 不透明类型（扩展）。
    Opaque {
        /// 域。
        domain: String,
        /// 类型名。
        name: String,
    },
    /// 完全没有类型信息（很多中间值就是没写 `value_info`）。
    Unknown,
}

impl ValueTypeKind {
    /// 前端展示用的简短形式，例如 `float32[1, 3, 224, ?]`。
    #[must_use]
    pub fn display(&self) -> String {
        match self {
            Self::Tensor {
                elem_type,
                shape: Some(dims),
            } => {
                let dims: Vec<String> = dims.iter().map(Dimension::display).collect();
                format!("{}[{}]", elem_type.name(), dims.join(", "))
            }
            Self::Tensor {
                elem_type,
                shape: None,
            } => elem_type.name().to_owned(),
            Self::Sequence { elem } => format!("seq<{}>", elem.display()),
            Self::Map {
                key_type,
                value_type,
            } => format!("map<{}, {}>", key_type.name(), value_type.display()),
            Self::Optional { inner } => format!("optional<{}>", inner.display()),
            Self::SparseTensor {
                elem_type,
                shape: Some(dims),
            } => {
                let dims: Vec<String> = dims.iter().map(Dimension::display).collect();
                format!("sparse<{}>[{}]>", elem_type.name(), dims.join(", "))
            }
            Self::SparseTensor {
                elem_type,
                shape: None,
            } => format!("sparse<{}>", elem_type.name()),
            Self::Opaque { domain, name } => {
                if domain.is_empty() {
                    name.clone()
                } else {
                    format!("{domain}.{name}")
                }
            }
            Self::Unknown => "?".to_owned(),
        }
    }

    /// 若这是张量/稀疏张量，返回元素类型。
    #[must_use]
    pub fn elem_type(&self) -> Option<DataType> {
        match self {
            Self::Tensor { elem_type, .. } | Self::SparseTensor { elem_type, .. } => {
                Some(*elem_type)
            }
            _ => None,
        }
    }
}

/// 一个值的完整类型信息。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ValueType {
    /// 类型种类。
    #[serde(flatten)]
    pub kind: ValueTypeKind,
}

impl ValueType {
    /// 无类型信息。
    #[must_use]
    pub fn unknown() -> Self {
        Self {
            kind: ValueTypeKind::Unknown,
        }
    }

    /// 展示字符串。
    #[must_use]
    pub fn display(&self) -> String {
        self.kind.display()
    }
}

impl Default for ValueType {
    fn default() -> Self {
        Self::unknown()
    }
}

impl ValueTypeKind {
    /// 直接从一个 `TypeProto` 得到类型种类。
    ///
    /// 属性里的 `tp` 字段、`value_info` 里的 `type` 字段都走这里，
    /// 保证"属性里内嵌的类型"和"值自身的类型"用同一套解析。
    #[must_use]
    pub fn from_type_proto(proto: &DynamicMessage) -> Self {
        kind_from_type_proto(proto)
    }
}

impl ValueType {
    /// 从 `TypeProto` 解析。
    ///
    /// `TypeProto` 的 `value` 是 oneof，这里只处理展示需要的分支；
    /// 认不出的分支一律退化为 [`ValueTypeKind::Unknown`]，而不是报错 ——
    /// 打开一个模型不应该因为某个新类型而失败。
    #[must_use]
    pub fn from_proto(proto: &DynamicMessage) -> Self {
        Self {
            kind: kind_from_type_proto(proto),
        }
    }
}

/// `TypeProto` → [`ValueTypeKind`]。
fn kind_from_type_proto(proto: &DynamicMessage) -> ValueTypeKind {
    // `TypeProto.value` 是 **oneof 名**，不是字段名 —— 用
    // `get_field_by_name("value")` 永远拿不到东西（会静默退化成 Unknown）。
    // 只能按候选分支字段名逐个问 `has_field_by_name`。
    // 字段名见 `proto/onnx.proto3:910-933` 的 `oneof value`。
    let Some(inner) = [
        "tensor_type",
        "sequence_type",
        "map_type",
        "optional_type",
        "sparse_tensor_type",
        "opaque_type",
    ]
    .iter()
    .find(|name| proto.has_field_by_name(name))
    .and_then(|name| message(proto, name)) else {
        return ValueTypeKind::Unknown;
    };

    let nested = |field| {
        Box::new(message(inner, field).map_or(ValueTypeKind::Unknown, kind_from_type_proto))
    };
    match inner.descriptor().full_name() {
        kind @ ("onnx.TypeProto.Tensor" | "onnx.TypeProto.SparseTensor") => {
            let elem_type = DataType::from_raw(loom_onnx::tensor::get_i32(inner, "elem_type"));
            let shape = message(inner, "shape").map(shape_from_proto);
            if kind == "onnx.TypeProto.Tensor" {
                ValueTypeKind::Tensor { elem_type, shape }
            } else {
                ValueTypeKind::SparseTensor { elem_type, shape }
            }
        }
        "onnx.TypeProto.Sequence" => ValueTypeKind::Sequence {
            elem: nested("elem_type"),
        },
        "onnx.TypeProto.Map" => ValueTypeKind::Map {
            key_type: DataType::from_raw(loom_onnx::tensor::get_i32(inner, "key_type")),
            value_type: nested("value_type"),
        },
        "onnx.TypeProto.Optional" => ValueTypeKind::Optional {
            inner: nested("elem_type"),
        },
        "onnx.TypeProto.Opaque" => ValueTypeKind::Opaque {
            domain: loom_onnx::tensor::get_string(inner, "domain"),
            name: loom_onnx::tensor::get_string(inner, "name"),
        },
        _ => ValueTypeKind::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 回归测试：`TypeProto.value` 是 oneof 名而非字段名，
    // 用 `get_field_by_name("value")` 会让**所有类型**静默退化成 Unknown。
    // 详见 doc/research/03-proto-fidelity.md。

    fn type_proto_with(field: &str, inner: DynamicMessage) -> DynamicMessage {
        let mut proto = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::TYPE_PROTO,
        ));
        proto.set_field_by_name(field, prost_reflect::Value::Message(inner));
        proto
    }

    #[test]
    fn tensor_type_is_parsed_from_oneof() {
        let mut tensor =
            DynamicMessage::new(loom_onnx::descriptor::message("onnx.TypeProto.Tensor"));
        tensor.set_field_by_name("elem_type", prost_reflect::Value::I32(1));
        let proto = type_proto_with("tensor_type", tensor);

        assert_eq!(
            ValueType::from_proto(&proto).display(),
            "float32",
            "未设置 shape 时只显示元素类型，不能显示成 ? 或 float32[]"
        );
    }

    #[test]
    fn tensor_shape_presence_is_respected() {
        let mut tensor =
            DynamicMessage::new(loom_onnx::descriptor::message("onnx.TypeProto.Tensor"));
        tensor.set_field_by_name("elem_type", prost_reflect::Value::I32(1));
        let mut shape =
            DynamicMessage::new(loom_onnx::descriptor::message("onnx.TensorShapeProto"));
        let mut dim = DynamicMessage::new(loom_onnx::descriptor::message(
            "onnx.TensorShapeProto.Dimension",
        ));
        dim.set_field_by_name("dim_value", prost_reflect::Value::I64(3));
        shape.set_field_by_name(
            "dim",
            prost_reflect::Value::List(vec![prost_reflect::Value::Message(dim)]),
        );
        tensor.set_field_by_name("shape", prost_reflect::Value::Message(shape));

        let proto = type_proto_with("tensor_type", tensor);
        assert_eq!(ValueType::from_proto(&proto).display(), "float32[3]");
    }

    #[test]
    fn unknown_displays_as_question_mark() {
        assert_eq!(ValueType::unknown().display(), "?");
    }

    #[test]
    fn tensor_display_includes_shape() {
        let kind = ValueTypeKind::Tensor {
            elem_type: DataType::Float,
            shape: Some(vec![
                Dimension::Fixed(1),
                Dimension::Symbolic("batch".to_owned()),
                Dimension::Unknown,
            ]),
        };
        assert_eq!(kind.display(), "float32[1, batch, ?]");
        assert_eq!(kind.elem_type(), Some(DataType::Float));
    }

    #[test]
    fn nested_display_is_readable() {
        let kind = ValueTypeKind::Sequence {
            elem: Box::new(ValueTypeKind::Tensor {
                elem_type: DataType::Int64,
                shape: None,
            }),
        };
        assert_eq!(kind.display(), "seq<int64>");
        assert_eq!(kind.elem_type(), None);
    }
}
