//! 按名称比较权重。外部数据分块比较引用区间，内联预览最多读取四个元素。

use super::{preview::tensor_preview, Identity};
use crate::dto::{
    DiffStatus, SparseChange, WeightConsumerView, WeightDiffView, WeightTensorView,
    WeightVerification,
};
use loom_ir::{Graph, Value};
use loom_onnx::fields::{list, message, messages, stored};
use loom_onnx::model::ModelOrigin;
use loom_onnx::tensor::{packed_byte_len, DataSource, DataType, TensorMeta};
use loom_onnx::Model;
use prost_reflect::{DynamicMessage, Value as ProtoValue};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

pub(super) type Tensors<'a> = HashMap<&'a str, &'a DynamicMessage>;

#[derive(Clone, Copy)]
pub(super) enum Initializer<'a> {
    Dense(&'a DynamicMessage),
    Sparse(&'a DynamicMessage),
}

impl<'a> Initializer<'a> {
    pub fn values(self) -> Option<&'a DynamicMessage> {
        match self {
            Self::Dense(proto) => Some(proto),
            Self::Sparse(proto) => message(proto, "values"),
        }
    }

    pub fn sparse(self) -> bool {
        matches!(self, Self::Sparse(_))
    }
}

pub(super) type Initializers<'a> = HashMap<&'a str, Initializer<'a>>;

pub(super) struct WeightSide<'model, 'map> {
    pub model: &'model Model,
    pub graph: &'model Graph,
    pub tensors: &'map Initializers<'model>,
    pub identity: &'model Identity,
}

pub(super) fn tensors(model: &Model) -> Initializers<'_> {
    let Ok(graph) = model.graph() else {
        return HashMap::new();
    };
    let mut tensors = HashMap::new();
    for tensor in messages(graph, "initializer")
        .map(Initializer::Dense)
        .chain(messages(graph, "sparse_initializer").map(Initializer::Sparse))
    {
        if let Some(name) = tensor
            .values()
            .and_then(|p| stored(p, "name"))
            .and_then(ProtoValue::as_str)
            .filter(|name| !name.is_empty())
        {
            tensors.entry(name).or_insert(tensor);
        }
    }
    tensors
}

pub(super) fn weight_changes(
    left_side: WeightSide<'_, '_>,
    right_side: WeightSide<'_, '_>,
) -> Vec<WeightDiffView> {
    fn initializers(graph: &Graph) -> HashMap<&str, &Value> {
        graph
            .values
            .iter()
            .filter(|value| value.is_initializer())
            .map(|value| (value.name.as_str(), value))
            .collect()
    }
    let (left, right) = (
        initializers(left_side.graph),
        initializers(right_side.graph),
    );
    let mut names: Vec<&str> = left.keys().chain(right.keys()).copied().collect();
    names.sort_unstable();
    names.dedup();
    let mut changes = Vec::new();
    for name in names {
        let (lv, rv) = (left.get(name).copied(), right.get(name).copied());
        let (lp, rp) = (
            left_side.tensors.get(name).copied(),
            right_side.tensors.get(name).copied(),
        );
        let mut sparse_changes = Vec::new();
        let mut unverified_sparse_parts = Vec::new();
        let (status, verification) = match (lv, rv) {
            (Some(lv), Some(rv)) => {
                let cmp = initializer_comparison(left_side.model, lv, lp, right_side.model, rv, rp);
                if let Some((values, indices)) = cmp.sparse_parts {
                    for (part, result) in [
                        (SparseChange::Values, values),
                        (SparseChange::Indices, indices),
                    ] {
                        match result {
                            WeightComparison::Different => sparse_changes.push(part),
                            WeightComparison::Unverified => unverified_sparse_parts.push(part),
                            WeightComparison::Same => {}
                        }
                    }
                }
                match cmp.result {
                    WeightComparison::Same => continue,
                    WeightComparison::Different => {
                        let verification = if unverified_sparse_parts.is_empty() {
                            WeightVerification::Verified
                        } else {
                            WeightVerification::Partial
                        };
                        (DiffStatus::Changed, verification)
                    }
                    WeightComparison::Unverified => {
                        (DiffStatus::Changed, WeightVerification::Unverified)
                    }
                }
            }
            (Some(_), None) => (DiffStatus::Removed, WeightVerification::Verified),
            (None, Some(_)) => (DiffStatus::Added, WeightVerification::Verified),
            (None, None) => continue,
        };
        // 同一配对节点在两侧共享 ID，消费者按首次出现顺序去重。
        let mut consumers = Vec::new();
        let mut seen = HashSet::new();
        for (graph, value, identity) in [
            (left_side.graph, lv, left_side.identity),
            (right_side.graph, rv, right_side.identity),
        ] {
            let Some(value) = value else { continue };
            for &id in &value.consumers {
                let Some(node) = graph.node(id) else { continue };
                let node_id = &identity.node(id).id;
                if seen.insert(node_id) {
                    consumers.push(WeightConsumerView {
                        node_id: node_id.clone(),
                        op_type: node.op_type.clone(),
                    });
                }
            }
        }
        changes.push(WeightDiffView {
            id: format!("weight:{name}"),
            name: name.to_owned(),
            status,
            verification,
            sparse_changes,
            unverified_sparse_parts,
            left: lv.map(|value| weight_tensor_view(value, lp)),
            right: rv.map(|value| weight_tensor_view(value, rp)),
            consumers,
        });
    }
    changes
}

const WEIGHT_PREVIEW_VALUES: usize = 4;

fn weight_tensor_view(value: &Value, tensor: Option<Initializer<'_>>) -> WeightTensorView {
    let meta = value.initializer.as_ref();
    let sparse = tensor.is_some_and(Initializer::sparse);
    let values = tensor.and_then(Initializer::values);
    let stored_meta = if sparse {
        values.and_then(|p| TensorMeta::from_proto(p).ok())
    } else {
        None
    };
    let preview_meta = if sparse { stored_meta.as_ref() } else { meta };
    let preview = values
        .zip(preview_meta)
        .and_then(|(p, m)| tensor_preview(p, m, WEIGHT_PREVIEW_VALUES));
    WeightTensorView {
        data_type: meta
            .map(|m| m.data_type.name().to_owned())
            .unwrap_or_else(|| value.ty.display()),
        dims: meta.map(|m| m.dims.clone()).unwrap_or_default(),
        sparse,
        has_more: preview.is_some()
            && preview_meta.is_some_and(|m| m.elements > WEIGHT_PREVIEW_VALUES as u64),
        preview,
    }
}

pub(super) fn typed_field(ty: DataType) -> Option<&'static str> {
    Some(match ty {
        DataType::Float | DataType::Complex64 => "float_data",
        DataType::Double | DataType::Complex128 => "double_data",
        DataType::String => "string_data",
        DataType::Int64 => "int64_data",
        DataType::Uint32 | DataType::Uint64 => "uint64_data",
        DataType::Int32
        | DataType::Float16
        | DataType::Bfloat16
        | DataType::Int16
        | DataType::Int8
        | DataType::Uint16
        | DataType::Uint8
        | DataType::Bool
        | DataType::Float8E4m3fn
        | DataType::Float8E4m3fnuz
        | DataType::Float8E5m2
        | DataType::Float8E5m2fnuz
        | DataType::Uint4
        | DataType::Int4
        | DataType::Float4e2m1
        | DataType::Float8e8m0
        | DataType::Uint2
        | DataType::Int2
        | DataType::Float6e2m3
        | DataType::Float6e3m2 => "int32_data",
        _ => return None,
    })
}

/// 按逻辑位宽逐元素比较，无需为两侧各分配一份完整字节数组。
/// 浮点数比较位模式，保留 NaN 载荷和有符号零。
pub(super) fn typed_bits(ty: DataType, value: &ProtoValue) -> Option<u64> {
    Some(match (ty, value) {
        (DataType::Float | DataType::Complex64, ProtoValue::F32(x)) => u64::from(x.to_bits()),
        (DataType::Double | DataType::Complex128, ProtoValue::F64(x)) => x.to_bits(),
        (DataType::Int64, ProtoValue::I64(x)) => *x as u64,
        (DataType::Uint64, ProtoValue::U64(x)) => *x,
        (DataType::Int32, ProtoValue::I32(x)) => u64::from(*x as u32),
        (DataType::Uint32, ProtoValue::U64(x)) => *x as u32 as u64,
        (
            DataType::Int16 | DataType::Uint16 | DataType::Float16 | DataType::Bfloat16,
            ProtoValue::I32(x),
        ) => u64::from(*x as u16),
        (
            DataType::Int8
            | DataType::Uint8
            | DataType::Float8E4m3fn
            | DataType::Float8E4m3fnuz
            | DataType::Float8E5m2
            | DataType::Float8E5m2fnuz
            | DataType::Float8e8m0,
            ProtoValue::I32(x),
        ) => u64::from(*x as u8),
        (DataType::Uint4 | DataType::Int4 | DataType::Float4e2m1, ProtoValue::I32(x)) => {
            u64::from((*x as u8) & 0x0f)
        }
        (DataType::Uint2 | DataType::Int2, ProtoValue::I32(x)) => u64::from((*x as u8) & 0x03),
        (DataType::Float6e2m3 | DataType::Float6e3m2, ProtoValue::I32(x)) => {
            u64::from((*x as u8) & 0x3f)
        }
        (DataType::Bool, ProtoValue::I32(x)) => u64::from(*x != 0),
        _ => return None,
    })
}

fn typed_equal(left: &DynamicMessage, right: &DynamicMessage, ty: DataType) -> Option<bool> {
    let field = typed_field(ty)?;
    let (a, b) = (list(left, field), list(right, field));
    if a.len() != b.len() {
        return Some(false);
    }
    if ty == DataType::String {
        return Some(a == b);
    }
    if matches!(ty.bits(), Some(2 | 4)) {
        // int32_data contains packed bytes, not one element per entry.
        for (l, r) in a.iter().zip(b) {
            if l.as_i32()? as u8 != r.as_i32()? as u8 {
                return Some(false);
            }
        }
        return Some(true);
    }
    for (l, r) in a.iter().zip(b) {
        if typed_bits(ty, l)? != typed_bits(ty, r)? {
            return Some(false);
        }
    }
    Some(true)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WeightComparison {
    Same,
    Different,
    Unverified,
}

struct InitializerComparison {
    result: WeightComparison,
    sparse_parts: Option<(WeightComparison, WeightComparison)>,
}

impl From<WeightComparison> for InitializerComparison {
    fn from(result: WeightComparison) -> Self {
        Self {
            result,
            sparse_parts: None,
        }
    }
}

fn external_path(model: &Model, meta: &TensorMeta) -> Option<PathBuf> {
    let ModelOrigin::File { path, .. } = model.origin() else {
        return None;
    };
    let location = PathBuf::from(
        meta.external_file
            .as_ref()
            .filter(|name| !name.is_empty())?,
    );
    if location.is_absolute() {
        Some(location)
    } else {
        Some(path.parent()?.join(location))
    }
}

fn external_range(model: &Model, meta: &TensorMeta, expected: u64) -> Option<File> {
    let path = external_path(model, meta)?;
    let mut file = File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() {
        return None;
    }
    let size = metadata.len();
    let offset = u64::try_from(meta.external_offset.unwrap_or(0)).ok()?;
    let length = match meta.external_length {
        Some(length) => u64::try_from(length).ok()?,
        None => expected,
    };
    if length != expected || offset.checked_add(length)? > size {
        return None;
    }
    file.seek(SeekFrom::Start(offset)).ok()?;
    Some(file)
}

fn external_equal(
    left_model: &Model,
    left: &TensorMeta,
    right_model: &Model,
    right: &TensorMeta,
) -> Option<bool> {
    let mut remaining = packed_byte_len(left.data_type, left.elements)?;
    let mut left_file = external_range(left_model, left, remaining)?;
    let mut right_file = external_range(right_model, right, remaining)?;
    let mut left_buffer = [0_u8; 64 * 1024];
    let mut right_buffer = [0_u8; 64 * 1024];
    while remaining > 0 {
        let count = usize::try_from(remaining.min(left_buffer.len() as u64)).ok()?;
        left_file.read_exact(&mut left_buffer[..count]).ok()?;
        right_file.read_exact(&mut right_buffer[..count]).ok()?;
        if left_buffer[..count] != right_buffer[..count] {
            return Some(false);
        }
        remaining -= count as u64;
    }
    Some(true)
}

fn typed_count(meta: &TensorMeta) -> Option<u64> {
    match meta.data_type {
        DataType::Complex64 | DataType::Complex128 => meta.elements.checked_mul(2),
        ty if matches!(ty.bits(), Some(2 | 4)) => packed_byte_len(ty, meta.elements),
        _ => Some(meta.elements),
    }
}

fn initializer_comparison(
    left_model: &Model,
    value_left: &Value,
    proto_left: Option<Initializer<'_>>,
    right_model: &Model,
    value_right: &Value,
    proto_right: Option<Initializer<'_>>,
) -> InitializerComparison {
    let (Some(lm), Some(rm)) = (&value_left.initializer, &value_right.initializer) else {
        return if value_left.initializer.is_some() != value_right.initializer.is_some() {
            WeightComparison::Different
        } else {
            WeightComparison::Unverified
        }
        .into();
    };
    if lm.data_type != rm.data_type || lm.dims != rm.dims {
        return WeightComparison::Different.into();
    }
    if value_left.is_graph_output() != value_right.is_graph_output() {
        return WeightComparison::Different.into();
    }
    match (proto_left, proto_right) {
        (Some(Initializer::Dense(lp)), Some(Initializer::Dense(rp))) => {
            tensor_comparison(left_model, lm, lp, right_model, rm, rp).into()
        }
        (Some(Initializer::Sparse(lp)), Some(Initializer::Sparse(rp))) => {
            let parts = sparse_parts(left_model, lp, right_model, rp);
            let result = match parts {
                (WeightComparison::Different, _) | (_, WeightComparison::Different) => {
                    WeightComparison::Different
                }
                (WeightComparison::Same, WeightComparison::Same) => WeightComparison::Same,
                _ => WeightComparison::Unverified,
            };
            InitializerComparison {
                result,
                sparse_parts: Some(parts),
            }
        }
        (Some(_), Some(_)) => WeightComparison::Different.into(),
        _ => WeightComparison::Unverified.into(),
    }
}

fn sparse_parts(
    left_model: &Model,
    lp: &DynamicMessage,
    right_model: &Model,
    rp: &DynamicMessage,
) -> (WeightComparison, WeightComparison) {
    let compare_component = |field| {
        let (Some(l), Some(r)) = (message(lp, field), message(rp, field)) else {
            return WeightComparison::Unverified;
        };
        let (Ok(lm), Ok(rm)) = (TensorMeta::from_proto(l), TensorMeta::from_proto(r)) else {
            return WeightComparison::Unverified;
        };
        if field == "indices"
            && (lm.data_type != DataType::Int64 || rm.data_type != DataType::Int64)
        {
            return WeightComparison::Unverified;
        }
        tensor_comparison(left_model, &lm, l, right_model, &rm, r)
    };
    (compare_component("values"), compare_component("indices"))
}

fn tensor_comparison(
    left_model: &Model,
    lm: &TensorMeta,
    lp: &DynamicMessage,
    right_model: &Model,
    rm: &TensorMeta,
    rp: &DynamicMessage,
) -> WeightComparison {
    if lm.data_type != rm.data_type || lm.dims != rm.dims {
        return WeightComparison::Different;
    }
    if matches!(lm.data_type, DataType::Undefined | DataType::Unknown(_))
        || matches!(lm.source, DataSource::Segmented)
        || matches!(rm.source, DataSource::Segmented)
        || (lm.elements != 0 && (lm.source == DataSource::Empty || rm.source == DataSource::Empty))
    {
        return WeightComparison::Unverified;
    }
    if lm.source != rm.source || (lm.source != DataSource::External && lm.byte_len != rm.byte_len) {
        return WeightComparison::Different;
    }
    match lm.source {
        DataSource::RawData | DataSource::TypedData => {
            if lm.source == DataSource::RawData {
                if let (Some(l), Some(r), Some(expected)) = (
                    stored(lp, "raw_data").and_then(ProtoValue::as_bytes),
                    stored(rp, "raw_data").and_then(ProtoValue::as_bytes),
                    packed_byte_len(lm.data_type, lm.elements),
                ) {
                    if l.len() as u64 == expected && r.len() as u64 == expected {
                        return if l == r {
                            WeightComparison::Same
                        } else {
                            WeightComparison::Different
                        };
                    }
                }
                return WeightComparison::Unverified;
            }
            let Some(field) = typed_field(lm.data_type) else {
                return WeightComparison::Unverified;
            };
            let Some(expected) = typed_count(lm) else {
                return WeightComparison::Unverified;
            };
            if list(lp, field).len() as u64 != expected || list(rp, field).len() as u64 != expected
            {
                return WeightComparison::Unverified;
            }
            match typed_equal(lp, rp, lm.data_type) {
                Some(true) => WeightComparison::Same,
                Some(false) => WeightComparison::Different,
                None => WeightComparison::Unverified,
            }
        }
        DataSource::External => match external_equal(left_model, lm, right_model, rm) {
            Some(true) => WeightComparison::Same,
            Some(false) => WeightComparison::Different,
            None => WeightComparison::Unverified,
        },
        DataSource::Empty if lm.elements == 0 => WeightComparison::Same,
        DataSource::Empty => WeightComparison::Unverified,
        DataSource::Segmented => WeightComparison::Unverified,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use loom_onnx::tensor::TensorMeta;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn typed_comparison_preserves_float_bits_and_logical_integer_widths() {
        let bits = |x| typed_bits(DataType::Float, &ProtoValue::F32(x)).unwrap();
        assert_ne!(bits(0.0), bits(-0.0));
        assert_eq!(bits(f32::NAN), bits(f32::NAN));
        assert_ne!(
            bits(f32::from_bits(0x7fc00001)),
            bits(f32::from_bits(0x7fc00002))
        );
        assert_eq!(typed_bits(DataType::Int8, &ProtoValue::I32(-1)), Some(255));
        assert_eq!(typed_bits(DataType::Bool, &ProtoValue::I32(23)), Some(1));
    }

    #[test]
    fn typed_preview_uses_signed_width_and_limits_length() {
        let mut tensor = DynamicMessage::new(loom_onnx::descriptor::tensor_descriptor());
        tensor.set_field_by_name("data_type", ProtoValue::I32(DataType::Int16.as_raw()));
        tensor.set_field_by_name("dims", ProtoValue::List(vec![ProtoValue::I64(5)]));
        tensor.set_field_by_name(
            "int32_data",
            ProtoValue::List([65535, 32768, 0, 1, 2].map(ProtoValue::I32).to_vec()),
        );
        let meta = TensorMeta::from_proto(&tensor).unwrap();
        assert_eq!(
            tensor_preview(&tensor, &meta, WEIGHT_PREVIEW_VALUES).unwrap(),
            ["-1", "-32768", "0", "1"]
        );
    }

    #[test]
    fn typed_comparison_covers_strings_complex_and_narrow_values() {
        let tensor = |ty: DataType, field: &str, values: Vec<ProtoValue>| {
            let mut tensor = DynamicMessage::new(loom_onnx::descriptor::tensor_descriptor());
            tensor.set_field_by_name("data_type", ProtoValue::I32(ty.as_raw()));
            tensor.set_field_by_name(field, ProtoValue::List(values));
            tensor
        };
        let left = tensor(
            DataType::String,
            "string_data",
            vec![ProtoValue::Bytes(b"left".to_vec().into())],
        );
        let right = tensor(
            DataType::String,
            "string_data",
            vec![ProtoValue::Bytes(b"right".to_vec().into())],
        );
        assert_eq!(typed_equal(&left, &right, DataType::String), Some(false));

        let nan = f32::from_bits(0x7fc0_0001);
        let left = tensor(
            DataType::Complex64,
            "float_data",
            vec![ProtoValue::F32(nan)],
        );
        let right = tensor(
            DataType::Complex64,
            "float_data",
            vec![ProtoValue::F32(nan)],
        );
        assert_eq!(typed_equal(&left, &right, DataType::Complex64), Some(true));
        assert_eq!(typed_bits(DataType::Int4, &ProtoValue::I32(-1)), Some(15));
        assert_eq!(typed_bits(DataType::Uint2, &ProtoValue::I32(7)), Some(3));
    }

    #[test]
    fn external_comparison_reads_the_referenced_ranges() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("loom-weight-test-{}-{nonce}", std::process::id()));
        let left_dir = root.join("left");
        let right_dir = root.join("right");
        std::fs::create_dir_all(&left_dir).unwrap();
        std::fs::create_dir_all(&right_dir).unwrap();
        let left_model_path = left_dir.join("model.onnx");
        let right_model_path = right_dir.join("model.onnx");
        std::fs::write(&left_model_path, []).unwrap();
        std::fs::write(&right_model_path, []).unwrap();
        std::fs::write(left_dir.join("weights.bin"), [9, 1, 2, 3, 8]).unwrap();
        std::fs::write(right_dir.join("weights.bin"), [7, 1, 2, 3, 6]).unwrap();
        let left_model = Model::from_path(&left_model_path).unwrap();
        let right_model = Model::from_path(&right_model_path).unwrap();
        let meta = TensorMeta {
            name: "w".into(),
            data_type: DataType::Uint8,
            dims: vec![3],
            elements: 3,
            source: DataSource::External,
            raw_data_len: None,
            external_file: Some("weights.bin".into()),
            external_offset: Some(1),
            external_length: Some(3),
            byte_len: Some(3),
        };
        assert_eq!(
            external_equal(&left_model, &meta, &right_model, &meta),
            Some(true)
        );
        let implicit = TensorMeta {
            external_length: None,
            ..meta.clone()
        };
        assert_eq!(
            external_equal(&left_model, &meta, &right_model, &implicit),
            Some(true)
        );
        let truncated = TensorMeta {
            external_length: Some(2),
            ..meta.clone()
        };
        assert_eq!(
            external_equal(&left_model, &meta, &right_model, &truncated),
            None
        );
        std::fs::write(right_dir.join("weights.bin"), [7, 1, 4, 3, 6]).unwrap();
        assert_eq!(
            external_equal(&left_model, &meta, &right_model, &meta),
            Some(false)
        );

        for path in [
            left_dir.join("model.onnx"),
            right_dir.join("model.onnx"),
            left_dir.join("weights.bin"),
            right_dir.join("weights.bin"),
        ] {
            std::fs::remove_file(path).unwrap();
        }
        std::fs::remove_dir(left_dir).unwrap();
        std::fs::remove_dir(right_dir).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn unreadable_external_weight_is_unverified_instead_of_same() {
        let model = Model::from_bytes(Vec::new()).unwrap();
        let value = Value {
            id: loom_ir::ValueId(0),
            name: "w".into(),
            ty: loom_ir::ValueType::unknown(),
            roles: vec![loom_ir::ValueRole::Initializer],
            initializer: Some(TensorMeta {
                name: "w".into(),
                data_type: DataType::Float,
                dims: vec![1],
                elements: 1,
                source: DataSource::External,
                raw_data_len: None,
                external_file: Some("missing.bin".into()),
                external_offset: Some(0),
                external_length: Some(4),
                byte_len: Some(4),
            }),
            producer: None,
            producer_slot: None,
            consumers: Vec::new(),
        };

        assert_eq!(
            initializer_comparison(&model, &value, None, &model, &value, None).result,
            WeightComparison::Unverified
        );
    }
}
