//! 按名称比较权重。外部数据分块比较引用区间，内联预览最多读取四个元素。

use super::{preview::tensor_preview, Identity};
use crate::dto::{
    DiffStatus, WeightConsumerView, WeightDiffView, WeightTensorView, WeightVerification,
};
use loom_ir::{Graph, Value};
use loom_onnx::fields::{list, messages, stored};
use loom_onnx::model::ModelOrigin;
use loom_onnx::tensor::{DataSource, DataType, TensorMeta};
use loom_onnx::Model;
use prost_reflect::{DynamicMessage, Value as ProtoValue};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

pub(super) type Tensors<'a> = HashMap<&'a str, &'a DynamicMessage>;

pub(super) struct WeightSide<'model, 'map> {
    pub model: &'model Model,
    pub graph: &'model Graph,
    pub tensors: &'map Tensors<'model>,
    pub identity: &'model Identity,
}

pub(super) fn tensors(model: &Model) -> Tensors<'_> {
    let Ok(graph) = model.graph() else {
        return HashMap::new();
    };
    messages(graph, "initializer")
        .map(|tensor| {
            (
                stored(tensor, "name")
                    .and_then(ProtoValue::as_str)
                    .unwrap_or_default(),
                tensor,
            )
        })
        .collect()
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
        let (status, verification) = match (lv, rv) {
            (Some(lv), Some(rv)) => {
                let (lp, rp) = (
                    left_side.tensors.get(name).copied(),
                    right_side.tensors.get(name).copied(),
                );
                match initializer_comparison(left_side.model, lv, lp, right_side.model, rv, rp) {
                    WeightComparison::Same => continue,
                    WeightComparison::Different => {
                        (DiffStatus::Changed, WeightVerification::Verified)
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
            left: lv.map(|value| weight_tensor_view(value, left_side.tensors.get(name).copied())),
            right: rv.map(|value| weight_tensor_view(value, right_side.tensors.get(name).copied())),
            consumers,
        });
    }
    changes
}

const WEIGHT_PREVIEW_VALUES: usize = 4;

fn weight_tensor_view(value: &Value, proto: Option<&DynamicMessage>) -> WeightTensorView {
    let meta = value.initializer.as_ref();
    let preview =
        meta.and_then(|m| proto.and_then(|p| tensor_preview(p, m, WEIGHT_PREVIEW_VALUES)));
    WeightTensorView {
        data_type: meta
            .map(|m| m.data_type.name().to_owned())
            .unwrap_or_else(|| value.ty.display()),
        dims: meta.map(|m| m.dims.clone()).unwrap_or_default(),
        has_more: preview.is_some()
            && meta.is_some_and(|m| m.elements > WEIGHT_PREVIEW_VALUES as u64),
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

fn external_path(model: &Model, meta: &TensorMeta) -> Option<PathBuf> {
    let ModelOrigin::File { path, .. } = model.origin() else {
        return None;
    };
    let location = PathBuf::from(meta.external_file.as_ref()?);
    if location.is_absolute() {
        Some(location)
    } else {
        Some(path.parent()?.join(location))
    }
}

fn external_range(model: &Model, meta: &TensorMeta) -> Option<(File, u64)> {
    let path = external_path(model, meta)?;
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let offset = u64::try_from(meta.external_offset.unwrap_or(0)).ok()?;
    let length = match meta.external_length {
        Some(length) => u64::try_from(length).ok()?,
        None => size.checked_sub(offset)?,
    };
    if offset.checked_add(length)? > size {
        return None;
    }
    file.seek(SeekFrom::Start(offset)).ok()?;
    Some((file, length))
}

fn external_equal(
    left_model: &Model,
    left: &TensorMeta,
    right_model: &Model,
    right: &TensorMeta,
) -> Option<bool> {
    let (mut left_file, left_length) = external_range(left_model, left)?;
    let (mut right_file, right_length) = external_range(right_model, right)?;
    if left_length != right_length {
        return Some(false);
    }
    let mut remaining = left_length;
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

fn initializer_comparison(
    left_model: &Model,
    value_left: &Value,
    proto_left: Option<&DynamicMessage>,
    right_model: &Model,
    value_right: &Value,
    proto_right: Option<&DynamicMessage>,
) -> WeightComparison {
    let (Some(lm), Some(rm)) = (&value_left.initializer, &value_right.initializer) else {
        return if value_left.initializer.is_some() != value_right.initializer.is_some() {
            WeightComparison::Different
        } else {
            WeightComparison::Unverified
        };
    };
    if lm.data_type != rm.data_type
        || lm.dims != rm.dims
        || lm.elements != rm.elements
        || lm.source != rm.source
        || lm.byte_len != rm.byte_len
    {
        return WeightComparison::Different;
    }
    if value_left.is_graph_output() != value_right.is_graph_output() {
        return WeightComparison::Different;
    }
    match lm.source {
        DataSource::RawData | DataSource::TypedData => {
            let (Some(lp), Some(rp)) = (proto_left, proto_right) else {
                return WeightComparison::Unverified;
            };
            if lm.elements == 0 {
                return WeightComparison::Same;
            }
            if lm.source == DataSource::RawData {
                return match (stored(lp, "raw_data"), stored(rp, "raw_data")) {
                    (Some(left), Some(right)) if left == right => WeightComparison::Same,
                    (Some(_), Some(_)) => WeightComparison::Different,
                    _ => WeightComparison::Unverified,
                };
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
        DataSource::Empty => WeightComparison::Same,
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
            initializer_comparison(&model, &value, None, &model, &value, None),
            WeightComparison::Unverified
        );
    }
}
