//! 有界张量预览，避免为大权重构造完整的数值副本。
use super::weights::{typed_bits, typed_field};
use loom_onnx::fields::{list, stored};
use loom_onnx::tensor::{DataSource, DataType, TensorMeta};
use prost_reflect::{DynamicMessage, Value as ProtoValue};

/// 原始字节按声明类型和小端序解码。未支持的类型不提供预览。
fn raw_text(ty: DataType, chunk: &[u8]) -> Option<String> {
    Some(match ty {
        DataType::Float => f32::from_le_bytes(chunk.try_into().ok()?).to_string(),
        DataType::Bfloat16 => {
            f32::from_bits(u32::from(u16::from_le_bytes(chunk.try_into().ok()?)) << 16).to_string()
        }
        DataType::Float16 => {
            let bits = u16::from_le_bytes(chunk.try_into().ok()?);
            let sign = if bits & 0x8000 == 0 { 1.0 } else { -1.0 };
            let fraction = f32::from(bits & 1023) / 1024.0;
            let number = match (bits >> 10) & 31 {
                0 => fraction * 2f32.powi(-14),
                31 if fraction == 0.0 => f32::INFINITY,
                31 => f32::NAN,
                exp => (1.0 + fraction) * 2f32.powi(i32::from(exp) - 15),
            };
            (sign * number).to_string()
        }
        DataType::Double => f64::from_le_bytes(chunk.try_into().ok()?).to_string(),
        DataType::Int64 => i64::from_le_bytes(chunk.try_into().ok()?).to_string(),
        DataType::Uint64 => u64::from_le_bytes(chunk.try_into().ok()?).to_string(),
        DataType::Int32 => i32::from_le_bytes(chunk.try_into().ok()?).to_string(),
        DataType::Uint32 => u32::from_le_bytes(chunk.try_into().ok()?).to_string(),
        DataType::Int16 => i16::from_le_bytes(chunk.try_into().ok()?).to_string(),
        DataType::Uint16 => u16::from_le_bytes(chunk.try_into().ok()?).to_string(),
        DataType::Int8 => (*chunk.first()? as i8).to_string(),
        DataType::Uint8 => chunk.first()?.to_string(),
        DataType::Bool => (*chunk.first()? != 0).to_string(),
        _ => return None,
    })
}

pub(super) fn tensor_preview(
    proto: &DynamicMessage,
    meta: &TensorMeta,
    limit: usize,
) -> Option<Vec<String>> {
    let ty = meta.data_type;
    let limit = limit.min(meta.elements as usize);
    if meta.elements == 0 {
        return Some(Vec::new());
    }
    if ty == DataType::String && meta.source == DataSource::TypedData {
        return list(proto, "string_data")
            .iter()
            .take(limit)
            .map(|v| {
                let bytes = v.as_bytes()?;
                let text = String::from_utf8_lossy(&bytes[..bytes.len().min(256)]);
                Some(if bytes.len() > 256 {
                    format!("{text:?}…")
                } else {
                    format!("{text:?}")
                })
            })
            .collect();
    }
    if matches!(ty, DataType::Complex64 | DataType::Complex128) {
        let component = if ty == DataType::Complex64 {
            DataType::Float
        } else {
            DataType::Double
        };
        let mut parts = meta.clone();
        parts.data_type = component;
        parts.elements = (limit * 2) as u64;
        let values = tensor_preview(proto, &parts, limit * 2)?;
        return Some(
            values
                .as_chunks::<2>()
                .0
                .iter()
                .map(|v| {
                    format!(
                        "{}{}{}i",
                        v[0],
                        if v[1].starts_with('-') { "" } else { "+" },
                        v[1]
                    )
                })
                .collect(),
        );
    }
    let bits = ty.bits()? as usize;
    if bits < 8 || (bits == 8 && !matches!(ty, DataType::Bool | DataType::Int8 | DataType::Uint8)) {
        return narrow_values(proto, meta, bits, limit);
    }
    let width = bits / 8;
    let values = match meta.source {
        DataSource::RawData => stored(proto, "raw_data")?
            .as_bytes()?
            .chunks_exact(width)
            .take(limit)
            .map(|chunk| raw_text(ty, chunk))
            .collect::<Option<Vec<_>>>()?,
        DataSource::TypedData => list(proto, typed_field(ty)?)
            .iter()
            .take(limit)
            .map(|value| {
                // 保留原有 float_data 预览精度。
                if let ProtoValue::F32(x) = value {
                    return Some(f64::from(*x).to_string());
                }
                raw_text(ty, &typed_bits(ty, value)?.to_le_bytes()[..width])
            })
            .collect::<Option<Vec<_>>>()?,
        DataSource::External | DataSource::Segmented | DataSource::Empty => return None,
    };
    (!values.is_empty()).then_some(values)
}

fn narrow_values(
    proto: &DynamicMessage,
    meta: &TensorMeta,
    bits: usize,
    limit: usize,
) -> Option<Vec<String>> {
    // 6 位数在 int32_data 中每项独占一个整数，在 raw_data 中连续打包。
    let stride = if meta.source == DataSource::TypedData && bits == 6 {
        8
    } else {
        bits
    };
    let byte = |index: usize| match meta.source {
        DataSource::TypedData => Some(list(proto, "int32_data").get(index)?.as_i32()? as u8),
        DataSource::RawData => stored(proto, "raw_data")?.as_bytes()?.get(index).copied(),
        _ => None,
    };
    (0..limit)
        .map(|i| {
            let offset = i * stride;
            let shift = offset % 8;
            let mut value = byte(offset / 8)? >> shift;
            if shift + bits > 8 {
                value |= byte(offset / 8 + 1)? << (8 - shift);
            }
            narrow_text(meta.data_type, value & (u8::MAX >> (8 - bits)))
        })
        .collect()
}

fn narrow_text(ty: DataType, x: u8) -> Option<String> {
    use DataType::*;
    // 尾数位数、符号位、指数偏移。FNUZ 的负零编码表示 NaN。
    let (fraction_bits, sign_bit, bias) = match ty {
        Uint4 | Uint2 => return Some(x.to_string()),
        Int4 => return Some(((x << 4) as i8 >> 4).to_string()),
        Int2 => return Some(((x << 6) as i8 >> 6).to_string()),
        Float4e2m1 => (1, 8, 1),
        Float6e2m3 => (3, 32, 1),
        Float6e3m2 => (2, 32, 3),
        Float8E4m3fn if x & 127 == 127 => return Some("NaN".into()),
        Float8E4m3fn => (3, 128, 7),
        Float8E4m3fnuz | Float8E5m2fnuz if x == 128 => return Some("NaN".into()),
        Float8E4m3fnuz => (3, 128, 8),
        Float8E5m2fnuz => (2, 128, 16),
        Float8E5m2 => return raw_text(Float16, &[0, x]),
        Float8e8m0 if x == 255 => return Some("NaN".into()),
        Float8e8m0 => return Some(2f64.powi(i32::from(x) - 127).to_string()),
        _ => return None,
    };
    let exp = (x & (sign_bit - 1)) >> fraction_bits;
    let scale: u8 = 1 << fraction_bits;
    let fraction = f32::from(x & (scale - 1)) / f32::from(scale);
    let sign = if x & sign_bit == 0 { 1.0 } else { -1.0 };
    let mantissa = if exp == 0 { fraction } else { 1.0 + fraction };
    Some((sign * mantissa * 2f32.powi(i32::from(exp.max(1)) - bias)).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_int4_ignores_padding_and_preserves_sign() {
        let mut t = DynamicMessage::new(loom_onnx::descriptor::tensor_descriptor());
        t.set_field_by_name("data_type", ProtoValue::I32(DataType::Int4.as_raw()));
        t.set_field_by_name("dims", ProtoValue::List(vec![ProtoValue::I64(3)]));
        t.set_field_by_name(
            "int32_data",
            ProtoValue::List(vec![ProtoValue::I32(0x8f), ProtoValue::I32(0x07)]),
        );
        let meta = TensorMeta::from_proto(&t).unwrap();
        assert_eq!(tensor_preview(&t, &meta, 64).unwrap(), ["-1", "-8", "7"]);
        assert_eq!(narrow_text(DataType::Float8E4m3fn, 0x38).unwrap(), "1");
        assert_eq!(narrow_text(DataType::Float8E5m2, 0xbc).unwrap(), "-1");
    }
}
