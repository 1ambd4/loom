//! 属性：`AttributeProto` 的规范化表示。
//!
//! ONNX 属性有 14 种 `AttributeType`，且 `AttributeProto` 里对应 14 个并行的
//! 数据字段 + 1 个 `type` 判别字段。这里把它们收敛成一个 Rust enum。
//!
//! # 一个必须处理的坑
//!
//! `AttributeProto.type` 与"哪个数据字段被填充"**并不总是同步**。
//! 老模型里常见 `type = UNDEFINED` 但 `i` 字段有值的情况。
//! 所以这里**以实际填充的字段为准**，`type` 只作为兜底。
//! 这与 ORT 的行为一致，也是 Netron reader 的做法。

use prost_reflect::{DynamicMessage, MapKey, Value};
use serde::Serialize;
use sha2::{Digest, Sha256};

use loom_onnx::fields::{list, message, messages};
use loom_onnx::tensor::DataType;

use crate::value::ValueTypeKind;

/// 一个张量的字面量（属性里内嵌的 tensor）。**不复制大张量数据。**
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TensorLiteral {
    /// 元素类型。
    pub data_type: DataType,
    /// 形状。
    pub dims: Vec<i64>,
    /// 元素个数。
    pub elements: u64,
    /// 可读的摘要：小张量给数值，大张量给形状与字节数。
    ///
    /// 这一层只给"能安全放进前端"的内容；真正的取值走
    /// `loom_onnx::tensor` + 按需读取。
    pub summary: String,
    /// 完整 protobuf 内容的稳定摘要，只用于语义比较，不发送到前端。
    #[serde(skip)]
    content_digest: [u8; 32],
}

/// 属性值的规范化表示。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum AttributeValue {
    /// 单精度浮点。
    Float(f32),
    /// 整数。
    Int(i64),
    /// 字符串（ONNX 里是 bytes，这里按 UTF-8 尽力解码）。
    String(String),
    /// 单个张量。
    Tensor(TensorLiteral),
    /// 子图。**只是索引**，真正的图在所属 [`crate::graph::Graph::subgraphs`] 里。
    ///
    /// 早期版本这里直接内联 `Box<Graph>`，结果每个子图同时存在于
    /// 「属性的值」和「Graph::subgraphs」两处；嵌套 30 层的模型（如
    /// `30_nested_loops.onnx`）会指数爆炸到 2^30 个节点。
    Subgraph(usize),
    /// 稀疏张量。
    SparseTensor(TensorLiteral),
    /// 类型。
    Type(ValueTypeKind),
    /// 浮点数组。
    Floats(Vec<f32>),
    /// 整数数组。
    Ints(Vec<i64>),
    /// 字符串数组。
    Strings(Vec<String>),
    /// 张量数组。
    Tensors(Vec<TensorLiteral>),
    /// 子图数组。同 [`Self::Subgraph`]，元素是索引。
    Subgraphs(Vec<usize>),
    /// 稀疏张量数组。
    SparseTensors(Vec<TensorLiteral>),
    /// 类型数组。
    Types(Vec<ValueTypeKind>),
    /// 引用了 function 的属性（`ref_attr_name`）。子图内节点常见。
    Ref(String),
    /// 本版本不认识的属性类型，保留原始 type 号。
    Unknown {
        /// `AttributeProto.type` 的原始值。
        raw_type: i32,
    },
}

impl AttributeValue {
    /// 展示用字符串。大张量只给形状，不给数值。
    #[must_use]
    pub fn display(&self) -> String {
        match self {
            Self::Float(value) => format!("{value}"),
            Self::Int(value) => format!("{value}"),
            Self::String(value) => format!("\"{value}\""),
            Self::Tensor(tensor) => tensor.summary.clone(),
            Self::Subgraph(_) => "<subgraph>".to_owned(),
            Self::SparseTensor(tensor) => format!("<sparse {}>", tensor.summary),
            Self::Type(kind) => kind.display(),
            Self::Floats(values) => preview(values),
            Self::Ints(values) => preview(values),
            Self::Strings(values) => preview(values),
            Self::Tensors(values) => format!("<{} tensors>", values.len()),
            Self::Subgraphs(values) => format!("<{} subgraphs>", values.len()),
            Self::SparseTensors(values) => format!("<{} sparse tensors>", values.len()),
            Self::Types(values) => format!("<{} types>", values.len()),
            Self::Ref(name) => format!("ref:{name}"),
            Self::Unknown { raw_type } => format!("<unknown type {raw_type}>"),
        }
    }
}

/// 数组的前若干个元素预览，超出部分用 `…` 表示。
fn preview<T: std::fmt::Display>(values: &[T]) -> String {
    const LIMIT: usize = 8;
    if values.is_empty() {
        return "[]".to_owned();
    }
    let shown: Vec<String> = values.iter().take(LIMIT).map(ToString::to_string).collect();
    if values.len() > LIMIT {
        format!("[{}, … {} more]", shown.join(", "), values.len() - LIMIT)
    } else {
        format!("[{}]", shown.join(", "))
    }
}

/// 一个带名字的属性。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Attribute {
    /// 属性名，如 `axis`、`kernel_shape`。
    pub name: String,
    /// 归一化后的值。
    pub value: AttributeValue,
    /// 原始 `AttributeProto.type`。保留用于诊断"type 与实际数据不一致"。
    pub raw_type: i32,
    /// `doc_string`。
    pub doc_string: String,
}

impl Attribute {
    /// 从 `AttributeProto` 解析。
    pub fn from_proto(proto: &DynamicMessage) -> Self {
        let name = loom_onnx::tensor::get_string(proto, "name");
        let doc_string = loom_onnx::tensor::get_string(proto, "doc_string");
        let raw_type = loom_onnx::tensor::get_i32(proto, "type");

        let value = parse_value(proto, raw_type);

        Self {
            name,
            value,
            raw_type,
            doc_string,
        }
    }
}

fn parse_value(proto: &DynamicMessage, raw_type: i32) -> AttributeValue {
    // `ref_attr_name` 只在 FunctionProto 的节点属性里用：此时属性没有数据，
    // 只有一个指向父作用域属性名的引用。必须"非空"才算，因为 proto3 里
    // 未设置与空串在 get 上无法区分。
    let reference = loom_onnx::tensor::get_string(proto, "ref_attr_name");
    if !reference.is_empty() {
        return AttributeValue::Ref(reference);
    }

    // ★ 关键：一律用 `has_field_by_name` 判断，绝不能用
    // `get_field_by_name(...)` 是否返回 `Some` 来判断 ——
    // prost-reflect 对**未设置**的字段也会返回默认值（message 字段返回空
    // `DynamicMessage`，标量返回 0 / 空串）。早期版本就是因为这个把每个
    // 属性都误判成了 `sparse_tensor`。
    let is_set = |field: &str| proto.has_field_by_name(field);

    // 判别顺序：先看 `type`（IR ≥ 0.0.2 必须写且与实际字段一致），
    // 但**不信任**它 —— 老模型有 type=UNDEFINED 而数据字段已填的情况。
    // 所以策略是：按 type 猜一次，若猜到的字段没被设置，再退回按字段存在性探测。
    let by_type = match raw_type {
        1 => Some("f"),
        2 => Some("i"),
        3 => Some("s"),
        4 => Some("t"),
        5 => Some("g"),
        11 => Some("sparse_tensor"),
        13 => Some("tp"),
        6 => Some("floats"),
        7 => Some("ints"),
        8 => Some("strings"),
        9 => Some("tensors"),
        10 => Some("graphs"),
        12 => Some("sparse_tensors"),
        14 => Some("type_protos"),
        _ => None,
    };

    let field = match by_type {
        Some(field) if is_set(field) => field,
        _ => match probe_lenient_order(proto) {
            Some(field) => field,
            // proto3 省略标量默认值和空列表，仍可从显式类型恢复。
            None if matches!(raw_type, 1..=3 | 6..=10 | 12 | 14) => by_type.unwrap(),
            None => return AttributeValue::Unknown { raw_type },
        },
    };

    match field {
        "f" => AttributeValue::Float(
            proto
                .get_field_by_name("f")
                .and_then(|value| value.as_f32())
                .unwrap_or_default(),
        ),
        "i" => AttributeValue::Int(
            proto
                .get_field_by_name("i")
                .and_then(|value| value.as_i64())
                .unwrap_or_default(),
        ),
        "s" => AttributeValue::String(
            proto
                .get_field_by_name("s")
                .as_deref()
                .map(string_from_bytes)
                .unwrap_or_default(),
        ),
        "t" => message(proto, "t")
            .map(|tensor| AttributeValue::Tensor(tensor_literal(tensor)))
            .unwrap_or(AttributeValue::Unknown { raw_type }),
        "g" => AttributeValue::Subgraph(usize::MAX),
        "tp" => message(proto, "tp")
            .map(|ty| AttributeValue::Type(ValueTypeKind::from_type_proto(ty)))
            .unwrap_or(AttributeValue::Unknown { raw_type }),
        "sparse_tensor" => message(proto, "sparse_tensor")
            .and_then(|sparse| {
                message(sparse, "values").map(|values| {
                    AttributeValue::SparseTensor(tensor_literal_with_content(values, sparse))
                })
            })
            .unwrap_or(AttributeValue::Unknown { raw_type }),
        "floats" => AttributeValue::Floats(
            list(proto, field)
                .iter()
                .filter_map(Value::as_f32)
                .collect(),
        ),
        "ints" => AttributeValue::Ints(
            list(proto, field)
                .iter()
                .filter_map(Value::as_i64)
                .collect(),
        ),
        "strings" => {
            AttributeValue::Strings(list(proto, field).iter().map(string_from_bytes).collect())
        }
        "tensors" => AttributeValue::Tensors(messages(proto, field).map(tensor_literal).collect()),
        "graphs" => AttributeValue::Subgraphs(vec![usize::MAX; list(proto, field).len()]),
        "type_protos" => AttributeValue::Types(
            messages(proto, field)
                .map(ValueTypeKind::from_type_proto)
                .collect(),
        ),
        "sparse_tensors" => AttributeValue::SparseTensors(
            messages(proto, field)
                .filter_map(|sparse| {
                    message(sparse, "values")
                        .map(|values| tensor_literal_with_content(values, sparse))
                })
                .collect(),
        ),
        _ => AttributeValue::Unknown { raw_type },
    }
}

/// 不看 `type`，纯按"哪个数据字段被设置"探测。
///
/// 顺序很重要：单值字段在前（更常见），repeated 在后。
/// 由于 ONNX 规定只有一个内容字段会被设置，这里的顺序只是防御性写法。
fn probe_lenient_order(proto: &DynamicMessage) -> Option<&'static str> {
    const CANDIDATES: [&str; 14] = [
        "i",
        "f",
        "s",
        "t",
        "g",
        "tp",
        "sparse_tensor",
        "ints",
        "floats",
        "strings",
        "tensors",
        "graphs",
        "type_protos",
        "sparse_tensors",
    ];
    CANDIDATES
        .into_iter()
        .find(|field| proto.has_field_by_name(field))
}

/// `s` 字段在 proto 里是 `bytes`，按 UTF-8 解码。
fn string_from_bytes(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Bytes(bytes) => String::from_utf8_lossy(bytes).into_owned(),
        _ => String::new(),
    }
}

fn tensor_literal(proto: &DynamicMessage) -> TensorLiteral {
    tensor_literal_with_content(proto, proto)
}

fn tensor_literal_with_content(proto: &DynamicMessage, content: &DynamicMessage) -> TensorLiteral {
    let data_type = DataType::from_raw(loom_onnx::tensor::get_i32(proto, "data_type"));
    let dims: Vec<_> = list(proto, "dims")
        .iter()
        .filter_map(Value::as_i64)
        .collect();
    let elements = loom_onnx::tensor::element_count(&dims);
    let summary = if dims.is_empty() {
        data_type.name().to_owned()
    } else {
        format!("{}{:?}", data_type.name(), dims)
    };
    TensorLiteral {
        data_type,
        dims,
        elements,
        summary,
        content_digest: message_digest(content),
    }
}

/// 对动态消息做确定性的流式摘要。大张量的 bytes 直接送入 hasher，不构造
/// 第二份 protobuf 字节。字段号和容器长度都参与，避免拼接边界产生歧义。
fn message_digest(message: &DynamicMessage) -> [u8; 32] {
    fn length(hasher: &mut Sha256, value: usize) {
        hasher.update((value as u64).to_le_bytes());
    }

    fn map_key(hasher: &mut Sha256, key: &MapKey) {
        match key {
            MapKey::Bool(value) => hasher.update([0, u8::from(*value)]),
            MapKey::I32(value) => {
                hasher.update([1]);
                hasher.update(value.to_le_bytes());
            }
            MapKey::I64(value) => {
                hasher.update([2]);
                hasher.update(value.to_le_bytes());
            }
            MapKey::U32(value) => {
                hasher.update([3]);
                hasher.update(value.to_le_bytes());
            }
            MapKey::U64(value) => {
                hasher.update([4]);
                hasher.update(value.to_le_bytes());
            }
            MapKey::String(value) => {
                hasher.update([5]);
                length(hasher, value.len());
                hasher.update(value.as_bytes());
            }
        }
    }

    fn value(hasher: &mut Sha256, current: &Value) {
        match current {
            Value::Bool(value) => hasher.update([0, u8::from(*value)]),
            Value::I32(value) => {
                hasher.update([1]);
                hasher.update(value.to_le_bytes());
            }
            Value::I64(value) => {
                hasher.update([2]);
                hasher.update(value.to_le_bytes());
            }
            Value::U32(value) => {
                hasher.update([3]);
                hasher.update(value.to_le_bytes());
            }
            Value::U64(value) => {
                hasher.update([4]);
                hasher.update(value.to_le_bytes());
            }
            Value::F32(value) => {
                hasher.update([5]);
                hasher.update(value.to_bits().to_le_bytes());
            }
            Value::F64(value) => {
                hasher.update([6]);
                hasher.update(value.to_bits().to_le_bytes());
            }
            Value::String(value) => {
                hasher.update([7]);
                length(hasher, value.len());
                hasher.update(value.as_bytes());
            }
            Value::Bytes(value) => {
                hasher.update([8]);
                length(hasher, value.len());
                hasher.update(value);
            }
            Value::EnumNumber(value) => {
                hasher.update([9]);
                hasher.update(value.to_le_bytes());
            }
            Value::Message(message) => {
                hasher.update([10]);
                message_fields(hasher, message);
            }
            Value::List(values) => {
                hasher.update([11]);
                length(hasher, values.len());
                for item in values {
                    value(hasher, item);
                }
            }
            Value::Map(values) => {
                hasher.update([12]);
                length(hasher, values.len());
                let mut entries: Vec<_> = values.iter().collect();
                entries.sort_by_key(|(key, _)| *key);
                for (key, item) in entries {
                    map_key(hasher, key);
                    value(hasher, item);
                }
            }
        }
    }

    fn message_fields(hasher: &mut Sha256, message: &DynamicMessage) {
        let mut fields: Vec<_> = message.fields().collect();
        fields.sort_by_key(|(field, _)| field.number());
        length(hasher, fields.len());
        for (field, item) in fields {
            hasher.update(field.number().to_le_bytes());
            value(hasher, item);
        }
    }

    let mut hasher = Sha256::new();
    message_fields(&mut hasher, message);
    hasher.finalize().into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_truncates_long_lists() {
        let values: Vec<i32> = (0..20).collect();
        let text = preview(&values);
        assert!(text.contains("… 12 more"), "{text}");
        assert!(preview(&[] as &[i32]) == "[]");
        assert_eq!(preview(&[1, 2, 3]), "[1, 2, 3]");
    }

    #[test]
    fn attribute_display_is_readable() {
        assert_eq!(AttributeValue::Int(42).display(), "42");
        assert_eq!(AttributeValue::Floats(vec![1.0, 2.0]).display(), "[1, 2]");
        assert_eq!(AttributeValue::String("relu".into()).display(), "\"relu\"");
    }

    #[test]
    fn tensor_literal_equality_includes_full_content() {
        let make = |last: u8| {
            let mut tensor = DynamicMessage::new(loom_onnx::descriptor::tensor_descriptor());
            tensor.set_field_by_name("data_type", Value::I32(DataType::Float.as_raw()));
            tensor.set_field_by_name("dims", Value::List(vec![Value::I64(2)]));
            tensor.set_field_by_name(
                "raw_data",
                Value::Bytes(vec![0, 0, 0, 0, last, 0, 0, 0].into()),
            );
            tensor_literal(&tensor)
        };

        let left = make(1);
        let right = make(2);
        assert_eq!(left.summary, right.summary);
        assert_ne!(left, right);
    }
}
