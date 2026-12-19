//! `TensorProto` 的读取辅助：数据类型、形状、按需取值。
//!
//! 这一层**不做**张量运算，只负责把 descriptor 里的原始字段变成 Rust 值。
//! 关键的约束是：**不要把大张量的数据加载进内存**（一个 2GB 的 initializer 完全合法）。
//! 所以元信息（dtype/形状/元素数/字节数）可以随便取，实际数值一律走
//! [`TensorMeta::source`] 描述的来源，由调用方按需、按窗口读取。

use crate::fields::{list, messages, stored};
use prost_reflect::{DynamicMessage, Value};
use serde::Serialize;

use crate::Result;

/// ONNX `TensorProto.DataType`。非穷举：未来版本会继续 append，未知值原样保留。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DataType {
    /// 未定义。
    Undefined,
    /// 32 位浮点。
    Float,
    /// 8 位无符号整数。
    Uint8,
    /// 8 位有符号整数。
    Int8,
    /// 16 位无符号整数。
    Uint16,
    /// 16 位有符号整数。
    Int16,
    /// 32 位有符号整数。
    Int32,
    /// 64 位有符号整数。
    Int64,
    /// 字符串。
    String,
    /// 布尔。
    Bool,
    /// 16 位浮点。
    Float16,
    /// 64 位浮点。
    Double,
    /// 32 位无符号整数。
    Uint32,
    /// 64 位无符号整数。
    Uint64,
    /// 复数：两个 32 位浮点。
    Complex64,
    /// 复数：两个 64 位浮点。
    Complex128,
    /// bfloat16。
    Bfloat16,
    /// FP8 E4M3FN。
    Float8E4m3fn,
    /// FP8 E4M3FNUZ。
    Float8E4m3fnuz,
    /// FP8 E5M2。
    Float8E5m2,
    /// FP8 E5M2FNUZ。
    Float8E5m2fnuz,
    /// 4 位无符号整数（packed）。
    Uint4,
    /// 4 位有符号整数（packed）。
    Int4,
    /// FP4 E2M1。
    Float4e2m1,
    /// FP8 E8M0。
    Float8e8m0,
    /// 2 位无符号整数（packed）。
    Uint2,
    /// 2 位有符号整数（packed）。
    Int2,
    /// FP6 E2M3。
    Float6e2m3,
    /// FP6 E3M2。
    Float6e3m2,
    /// 本 descriptor 不认识的类型（来自更新版本的 ONNX）。
    Unknown(i32),
}

impl DataType {
    /// 从 `TensorProto.data_type` 的原始整数构造。
    #[must_use]
    pub fn from_raw(raw: i32) -> Self {
        match raw {
            0 => Self::Undefined,
            1 => Self::Float,
            2 => Self::Uint8,
            3 => Self::Int8,
            4 => Self::Uint16,
            5 => Self::Int16,
            6 => Self::Int32,
            7 => Self::Int64,
            8 => Self::String,
            9 => Self::Bool,
            10 => Self::Float16,
            11 => Self::Double,
            12 => Self::Uint32,
            13 => Self::Uint64,
            14 => Self::Complex64,
            15 => Self::Complex128,
            16 => Self::Bfloat16,
            17 => Self::Float8E4m3fn,
            18 => Self::Float8E4m3fnuz,
            19 => Self::Float8E5m2,
            20 => Self::Float8E5m2fnuz,
            21 => Self::Uint4,
            22 => Self::Int4,
            23 => Self::Float4e2m1,
            24 => Self::Float8e8m0,
            25 => Self::Uint2,
            26 => Self::Int2,
            27 => Self::Float6e2m3,
            28 => Self::Float6e3m2,
            other => Self::Unknown(other),
        }
    }

    /// 原始整数形式。
    #[must_use]
    pub fn as_raw(self) -> i32 {
        match self {
            Self::Undefined => 0,
            Self::Float => 1,
            Self::Uint8 => 2,
            Self::Int8 => 3,
            Self::Uint16 => 4,
            Self::Int16 => 5,
            Self::Int32 => 6,
            Self::Int64 => 7,
            Self::String => 8,
            Self::Bool => 9,
            Self::Float16 => 10,
            Self::Double => 11,
            Self::Uint32 => 12,
            Self::Uint64 => 13,
            Self::Complex64 => 14,
            Self::Complex128 => 15,
            Self::Bfloat16 => 16,
            Self::Float8E4m3fn => 17,
            Self::Float8E4m3fnuz => 18,
            Self::Float8E5m2 => 19,
            Self::Float8E5m2fnuz => 20,
            Self::Uint4 => 21,
            Self::Int4 => 22,
            Self::Float4e2m1 => 23,
            Self::Float8e8m0 => 24,
            Self::Uint2 => 25,
            Self::Int2 => 26,
            Self::Float6e2m3 => 27,
            Self::Float6e3m2 => 28,
            Self::Unknown(raw) => raw,
        }
    }

    /// ONNX 规范里的类型名（用于前端展示）。
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Undefined => "undefined",
            Self::Float => "float32",
            Self::Uint8 => "uint8",
            Self::Int8 => "int8",
            Self::Uint16 => "uint16",
            Self::Int16 => "int16",
            Self::Int32 => "int32",
            Self::Int64 => "int64",
            Self::String => "string",
            Self::Bool => "bool",
            Self::Float16 => "float16",
            Self::Double => "float64",
            Self::Uint32 => "uint32",
            Self::Uint64 => "uint64",
            Self::Complex64 => "complex64",
            Self::Complex128 => "complex128",
            Self::Bfloat16 => "bfloat16",
            Self::Float8E4m3fn => "float8e4m3fn",
            Self::Float8E4m3fnuz => "float8e4m3fnuz",
            Self::Float8E5m2 => "float8e5m2",
            Self::Float8E5m2fnuz => "float8e5m2fnuz",
            Self::Uint4 => "uint4",
            Self::Int4 => "int4",
            Self::Float4e2m1 => "float4e2m1",
            Self::Float8e8m0 => "float8e8m0",
            Self::Uint2 => "uint2",
            Self::Int2 => "int2",
            Self::Float6e2m3 => "float6e2m3",
            Self::Float6e3m2 => "float6e3m2",
            Self::Unknown(_) => "unknown",
        }
    }

    /// 单个元素占多少位。`String`/`Undefined` 返回 `None`（变长或未知）。
    ///
    /// 注意 4-bit / 2-bit 类型返回 4 和 2 而不是 1：它们的存储是 **packed** 的，
    /// 两个元素挤一个字节，计算字节数时必须按位算。
    #[must_use]
    pub fn bits(self) -> Option<u32> {
        Some(match self {
            Self::Float | Self::Int32 | Self::Uint32 => 32,
            Self::Float16 | Self::Bfloat16 | Self::Int16 | Self::Uint16 => 16,
            Self::Double | Self::Int64 | Self::Uint64 => 64,
            Self::Int8 | Self::Uint8 | Self::Bool => 8,
            Self::Complex64 => 64,
            Self::Complex128 => 128,
            Self::Float8E4m3fn
            | Self::Float8E4m3fnuz
            | Self::Float8E5m2
            | Self::Float8E5m2fnuz
            | Self::Float8e8m0 => 8,
            Self::Uint4 | Self::Int4 | Self::Float4e2m1 => 4,
            Self::Uint2 | Self::Int2 => 2,
            Self::Float6e2m3 | Self::Float6e3m2 => 6,
            Self::String | Self::Undefined | Self::Unknown(_) => return None,
        })
    }

    /// 是否为定点小的 packed 类型（4-bit / 2-bit），这类的字节数要向上取整。
    #[must_use]
    pub fn is_sub_byte(self) -> bool {
        matches!(self.bits(), Some(2) | Some(4) | Some(6))
    }
}

impl Serialize for DataType {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(self.name())
    }
}

/// initializer 的数值存放位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum DataSource {
    /// 数值在 `raw_data` 里（小端、按类型紧密排列）。
    RawData,
    /// 数值在 `float_data` / `int32_data` / 等类型化数组里。
    TypedData,
    /// 数值在外部文件里（`external_data` + `data_location = EXTERNAL`）。
    External,
    /// 数值由 segment 表示（`segment` 字段，几乎没人用）。
    Segmented,
    /// 没有任何数据（例如稀疏张量以外只有形状的场景）。
    Empty,
}

/// 一个 initializer / 常量张量的元信息。**不持有数据本身。**
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TensorMeta {
    /// 张量名。
    pub name: String,
    /// 元素类型。
    pub data_type: DataType,
    /// 形状。空 vec 且 `has_dims = true` 表示标量。
    pub dims: Vec<i64>,
    /// 元素总数。标量为 1。
    pub elements: u64,
    /// 数据来源。
    pub source: DataSource,
    /// 若 `source == RawData`，`raw_data` 的字节数。
    pub raw_data_len: Option<u64>,
    /// 若 `source == External`，外部文件名。
    pub external_file: Option<String>,
    /// 若 `source == External`，文件内偏移。
    pub external_offset: Option<i64>,
    /// 若 `source == External`，要读的字节数。
    pub external_length: Option<i64>,
    /// 数据字节数估算（`String` 无法估算时为 `None`）。
    pub byte_len: Option<u64>,
}

impl TensorMeta {
    /// Logical metadata for a SparseTensorProto. The component payloads keep
    /// their own shapes: the stored values describe NNZ, not the dense shape.
    pub fn from_sparse_proto(proto: &DynamicMessage) -> Option<Self> {
        let mut meta = Self::from_proto(crate::fields::message(proto, "values")?).ok()?;
        meta.dims = list(proto, "dims").iter().map(value_as_i64).collect();
        meta.elements = element_count(&meta.dims);
        meta.byte_len = meta
            .byte_len
            .zip(
                crate::fields::message(proto, "indices")
                    .and_then(|indices| Self::from_proto(indices).ok()?.byte_len),
            )
            .and_then(|(values, indices)| values.checked_add(indices));
        Some(meta)
    }

    /// 从 `TensorProto` 读取元信息。
    pub fn from_proto(proto: &DynamicMessage) -> Result<Self> {
        let name = get_string(proto, "name");
        let data_type = DataType::from_raw(get_i32(proto, "data_type"));

        let dims: Vec<_> = list(proto, "dims").iter().map(value_as_i64).collect();
        let elements = element_count(&dims);

        let external_file = get_entry_value(proto, "external_data", "location");
        // Keep malformed numbers distinct from missing numbers, which have
        // valid defaults. The reader rejects negative ranges.
        let external_number = |key| {
            get_entry_value(proto, "external_data", key).map(|raw| raw.parse::<i64>().unwrap_or(-1))
        };
        let external_offset = external_number("offset");
        let external_length = external_number("length");

        let raw_data_len = proto
            .get_field_by_name("raw_data")
            .and_then(|value| value.as_bytes().map(|bytes| bytes.len() as u64));
        let has_typed = || {
            [
                "float_data",
                "int32_data",
                "int64_data",
                "double_data",
                "uint64_data",
                "string_data",
            ]
            .iter()
            .any(|field| !list(proto, field).is_empty())
        };
        let external = get_i32(proto, "data_location") == 1 || external_file.is_some();
        let source = if external {
            DataSource::External
        } else if proto.has_field_by_name("segment") {
            DataSource::Segmented
        } else if raw_data_len.is_some_and(|len| len > 0) {
            DataSource::RawData
        } else if has_typed() {
            DataSource::TypedData
        } else {
            DataSource::Empty
        };

        let byte_len = match source {
            DataSource::External => external_length.and_then(|length| length.try_into().ok()),
            DataSource::RawData => raw_data_len,
            DataSource::Segmented | DataSource::TypedData | DataSource::Empty => {
                packed_byte_len(data_type, elements)
            }
        };

        Ok(Self {
            name,
            data_type,
            dims,
            elements,
            source,
            raw_data_len,
            external_file,
            external_offset,
            external_length,
            byte_len,
        })
    }
}

/// 形状描述：区分"未知"和"空"。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub enum Dimension {
    /// 静态维度。
    Fixed(i64),
    /// 符号维度，如 `batch`。
    Symbolic(String),
    /// 未知（既没有 dim_value 也没有 dim_param）。
    Unknown,
}

impl Dimension {
    /// 前端展示用字符串。
    #[must_use]
    pub fn display(&self) -> String {
        match self {
            Self::Fixed(value) => value.to_string(),
            Self::Symbolic(name) => name.clone(),
            Self::Unknown => "?".to_owned(),
        }
    }
}

/// 从 `TensorShapeProto`（或 `TypeProto.tensor_type.shape`）读出维度。
pub fn shape_from_proto(shape: &DynamicMessage) -> Vec<Dimension> {
    list(shape, "dim")
        .iter()
        .map(|dim| {
            let Value::Message(dim) = dim else {
                return Dimension::Unknown;
            };
            // `Dimension.value` 是 oneof，未设置的分支 `get_field_by_name` 也会返回
            // 默认值（`I64(0)` / `String("")`），所以必须先问 `has_field_by_name`。
            if dim.has_field_by_name("dim_value") {
                if let Some(Value::I64(fixed)) = dim.get_field_by_name("dim_value").as_deref() {
                    return Dimension::Fixed(*fixed);
                }
            }
            if dim.has_field_by_name("dim_param") {
                if let Some(Value::String(symbol)) = dim.get_field_by_name("dim_param").as_deref() {
                    if !symbol.is_empty() {
                        return Dimension::Symbolic(symbol.clone());
                    }
                }
            }
            Dimension::Unknown
        })
        .collect()
}

/// 元素总数。`dims` 为空时是标量，返回 1。
///
/// 溢出时返回 `u64::MAX`（一个畸形的 dims 不该让整个加载流程崩掉）。
pub fn element_count(dims: &[i64]) -> u64 {
    if dims.is_empty() {
        return 1;
    }
    let mut total: u64 = 1;
    for dim in dims {
        if *dim < 0 {
            // 动态维度不可能出现在 initializer 上；当作 0 处理并让数量归零。
            return 0;
        }
        total = total.saturating_mul(*dim as u64);
    }
    total
}

/// 按 `data_type` 与元素数算出**理论**字节数（不含 string）。
///
/// 对 4-bit / 2-bit 类型按位累加后向上取整。
#[must_use]
pub fn packed_byte_len(data_type: DataType, elements: u64) -> Option<u64> {
    let bits = u64::from(data_type.bits()?);
    if bits == 0 {
        return None;
    }
    // (elements * bits + 7) / 8，先除后乘避免溢出到 u64::MAX 之后丢精度。
    let total_bits = elements.checked_mul(bits)?;
    Some(total_bits.div_ceil(8))
}

// ---------------------------------------------------------------------------
// DynamicMessage 取值小工具
//
// 这些函数刻意处理"字段不存在"和"字段存在但是默认值"两种情况，
// 因为 proto3 语义下二者在读侧等价，但写侧不等价（见 doc/research/03-proto-fidelity.md）。
// ---------------------------------------------------------------------------

/// 读 string 字段，不存在返回空串。
pub fn get_string(message: &DynamicMessage, field: &str) -> String {
    get_optional_string(message, field).unwrap_or_default()
}

/// 读 string 字段，不存在返回 `None`（区别于空串）。
pub fn get_optional_string(message: &DynamicMessage, field: &str) -> Option<String> {
    message
        .get_field_by_name(field)
        .and_then(|value| value.as_str().map(ToOwned::to_owned))
}

/// 读 int32 字段，不存在返回 0。
pub fn get_i32(message: &DynamicMessage, field: &str) -> i32 {
    message
        .get_field_by_name(field)
        .and_then(|value| value.as_i32().or_else(|| value.as_enum_number()))
        .unwrap_or_default()
}

/// 读 int64 字段，不存在返回 0。
pub fn get_i64(message: &DynamicMessage, field: &str) -> i64 {
    message
        .get_field_by_name(field)
        .and_then(|value| value.as_i64())
        .unwrap_or_default()
}

/// 从 repeated `StringStringEntryProto` 里按键取值（`metadata_props` /
/// `external_data` 都是这种结构）。
///
/// 注意这里不能当 map 处理：ONNX 用的是 repeated message 而非 protobuf map，
/// 同一个 key 可能出现多次，取第一个即可（与 ORT 行为一致）。
pub fn get_entry_value(message: &DynamicMessage, field: &str, key: &str) -> Option<String> {
    messages(message, field)
        .find(|entry| get_string(entry, "key") == key)
        .map(|entry| get_string(entry, "value"))
}

/// 读 repeated `StringStringEntryProto`，转成有序的 key/value 列表。
///
/// **顺序要保留**：ONNX 不保证 metadata 的顺序，但保真写入需要原样回写。
pub fn get_entries(message: &DynamicMessage, field: &str) -> Vec<(String, String)> {
    messages(message, field)
        .map(|entry| (get_string(entry, "key"), get_string(entry, "value")))
        .collect()
}

/// 把一个标量 `TensorProto`（`dims` 为空）解成展示文本，供前端画 chip。
///
/// 只覆盖 Netron [`Formatter.tensor`] 会直接打印数值的那些类型（Float /
/// Double / Int64 / Int32 / Int8 / Uint8 / Int16 / Uint16 / Uint32 / Uint64 /
/// Bool / String），解不出来返回 `None`。**`dims` 非空一律返回 `None`**：
/// 非标量张量在视图里画的是形状 `〈d1×d2〉`，不是数值。
///
/// 数字格式与 Netron（JS 的 `number` → 字符串）保持一致：整数不带小数点，
/// `NaN` / `Infinity` / `-Infinity` 保持原名。
#[must_use]
pub fn scalar_text(proto: &DynamicMessage) -> Option<String> {
    if !list(proto, "dims").is_empty() {
        return None;
    }
    let data_type = DataType::from_raw(get_i32(proto, "data_type"));
    let first = |field: &str| list(proto, field).first();
    let first_i32 = || first("int32_data")?.as_i32();
    let raw = || stored(proto, "raw_data")?.as_bytes();
    let half_bits = || {
        first_i32()
            .map(|v| v as u16)
            .or_else(|| Some(u16::from_le_bytes(raw()?.get(..2)?.try_into().ok()?)))
    };
    match data_type {
        DataType::Float => {
            let value = first("float_data")
                .and_then(Value::as_f32)
                .or_else(|| read_f32_le(raw()?))?;
            Some(format_float(f64::from(value)))
        }
        DataType::Double => {
            let value = first("double_data")
                .and_then(Value::as_f64)
                .or_else(|| read_f64_le(raw()?))?;
            Some(format_float(value))
        }
        DataType::Float16 => {
            let bits = half_bits()?;
            Some(format_float(f64::from(f16_to_f32(bits))))
        }
        DataType::Bfloat16 => {
            let bits = half_bits()?;
            Some(format_float(f64::from(f32::from_bits(
                u32::from(bits) << 16,
            ))))
        }
        DataType::Int64 => {
            let value = first("int64_data")
                .and_then(Value::as_i64)
                .or_else(|| read_i64_le(raw()?))?;
            Some(value.to_string())
        }
        DataType::Int32
        | DataType::Int16
        | DataType::Int8
        | DataType::Uint16
        | DataType::Uint8
        | DataType::Int4
        | DataType::Uint4
        | DataType::Int2
        | DataType::Uint2 => {
            // ONNX 把所有窄整型塞进 int32_data；raw_data 是紧打包的。
            let value = first_i32().or_else(|| {
                let bytes = raw()?;
                if data_type == DataType::Int32 {
                    read_i32_le(bytes)
                } else {
                    bytes.first().map(|byte| i32::from(*byte))
                }
            })?;
            Some(value.to_string())
        }
        DataType::Bool => {
            let value = first_i32()
                .or_else(|| raw().and_then(|bytes| bytes.first().map(|b| i32::from(*b))))?;
            Some(if value == 0 {
                "false".to_owned()
            } else {
                "true".to_owned()
            })
        }
        DataType::String => {
            let bytes = first("string_data")?.as_bytes()?;
            Some(format!("\"{}\"", String::from_utf8_lossy(bytes)))
        }
        DataType::Uint64 | DataType::Uint32 => {
            let value = first("uint64_data")
                .and_then(Value::as_u64)
                .or_else(|| read_u64_le(raw()?))?;
            Some(value.to_string())
        }
        _ => None,
    }
}

fn read_f32_le(bytes: &[u8]) -> Option<f32> {
    Some(f32::from_le_bytes(bytes.get(0..4)?.try_into().ok()?))
}

fn read_f64_le(bytes: &[u8]) -> Option<f64> {
    Some(f64::from_le_bytes(bytes.get(0..8)?.try_into().ok()?))
}

fn read_i32_le(bytes: &[u8]) -> Option<i32> {
    Some(i32::from_le_bytes(bytes.get(0..4)?.try_into().ok()?))
}

fn read_i64_le(bytes: &[u8]) -> Option<i64> {
    Some(i64::from_le_bytes(bytes.get(0..8)?.try_into().ok()?))
}

fn read_u64_le(bytes: &[u8]) -> Option<u64> {
    Some(u64::from_le_bytes(bytes.get(0..8)?.try_into().ok()?))
}

fn f16_to_f32(bits: u16) -> f32 {
    let sign = u32::from(bits & 0x8000) << 16;
    let exponent = u32::from((bits >> 10) & 0x1f);
    let mantissa = u32::from(bits & 0x03ff);
    let value = if exponent == 0 {
        // 次正规数（含 0）
        if mantissa == 0 {
            sign
        } else {
            let mut mantissa = mantissa;
            let mut exponent: i32 = -14;
            while mantissa & 0x0400 == 0 {
                mantissa <<= 1;
                exponent -= 1;
            }
            mantissa &= 0x03ff;
            sign | (u32::try_from(exponent + 127).unwrap_or(0) << 23) | (mantissa << 13)
        }
    } else if exponent == 0x1f {
        sign | 0x7f80_0000 | (mantissa << 13)
    } else {
        sign | ((exponent + 112) << 23) | (mantissa << 13)
    };
    f32::from_bits(value)
}

/// 与 JS 的 `number.toString()` 接近：-0 打印为 `0`，其余走 Rust 默认格式
/// （整数族不带小数点，NaN/Infinity 保持原名）。
fn format_float(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_owned();
    }
    if value.is_infinite() {
        return if value.is_sign_positive() {
            "Infinity".to_owned()
        } else {
            "-Infinity".to_owned()
        };
    }
    if value == 0.0 {
        return "0".to_owned();
    }
    value.to_string()
}

fn value_as_i64(value: &Value) -> i64 {
    match value {
        Value::I32(raw) => i64::from(*raw),
        Value::I64(raw) => *raw,
        Value::U32(raw) => i64::from(*raw),
        Value::U64(raw) => i64::try_from(*raw).unwrap_or(i64::MAX),
        Value::EnumNumber(raw) => i64::from(*raw),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_type_roundtrips() {
        for raw in 0..=28 {
            assert_eq!(DataType::from_raw(raw).as_raw(), raw);
        }
        assert_eq!(DataType::from_raw(99).as_raw(), 99);
        assert!(matches!(DataType::from_raw(99), DataType::Unknown(99)));
    }

    // 回归测试：`prost-reflect` 的 `get_field_by_name` 对未设置字段也返回默认值，
    // 只有 `has_field_by_name` 能区分。这两个 bug 曾导致"所有维度变 0"和
    // "所有 initializer 被判成 segmented"，且完全不报错。详见 doc/research/03-proto-fidelity.md。

    #[test]
    fn shape_from_proto_distinguishes_oneof_dim_branches() {
        let mut shape = DynamicMessage::new(crate::descriptor::message("onnx.TensorShapeProto"));
        let mut fixed = DynamicMessage::new(crate::descriptor::message(
            "onnx.TensorShapeProto.Dimension",
        ));
        fixed.set_field_by_name("dim_value", Value::I64(4));
        let mut symbolic = DynamicMessage::new(crate::descriptor::message(
            "onnx.TensorShapeProto.Dimension",
        ));
        symbolic.set_field_by_name("dim_param", Value::String("batch".to_owned()));
        let empty = DynamicMessage::new(crate::descriptor::message(
            "onnx.TensorShapeProto.Dimension",
        ));
        shape.set_field_by_name(
            "dim",
            Value::List(vec![
                Value::Message(fixed),
                Value::Message(symbolic),
                Value::Message(empty),
            ]),
        );

        assert_eq!(
            shape_from_proto(&shape),
            vec![
                Dimension::Fixed(4),
                Dimension::Symbolic("batch".to_owned()),
                Dimension::Unknown,
            ]
        );
    }

    #[test]
    fn tensor_meta_uses_raw_data_when_segment_absent() {
        let mut proto = DynamicMessage::new(crate::descriptor::message("onnx.TensorProto"));
        proto.set_field_by_name("name", Value::String("w".to_owned()));
        proto.set_field_by_name("data_type", Value::I32(1));
        proto.set_field_by_name("dims", Value::List(vec![Value::I64(2)]));
        proto.set_field_by_name("raw_data", Value::Bytes(vec![0u8; 8].into()));

        let meta = TensorMeta::from_proto(&proto).expect("meta");
        assert_eq!(
            meta.source,
            DataSource::RawData,
            "segment 未设置时不能判成 Segmented"
        );
    }

    #[test]
    fn element_count_handles_scalar_and_dims() {
        assert_eq!(element_count(&[]), 1);
        assert_eq!(element_count(&[3]), 3);
        assert_eq!(element_count(&[2, 3, 4]), 24);
        assert_eq!(element_count(&[0, 3]), 0);
        assert_eq!(element_count(&[-1, 3]), 0);
    }

    #[test]
    fn packed_byte_len_accounts_for_sub_byte_types() {
        assert_eq!(packed_byte_len(DataType::Float, 3), Some(12));
        assert_eq!(packed_byte_len(DataType::Float16, 3), Some(6));
        // 4-bit: 3 个元素 = 12 bit = 2 字节。
        assert_eq!(packed_byte_len(DataType::Uint4, 3), Some(2));
        // 2-bit: 5 个元素 = 10 bit = 2 字节。
        assert_eq!(packed_byte_len(DataType::Uint2, 5), Some(2));
        assert_eq!(packed_byte_len(DataType::String, 3), None);
    }

    #[test]
    fn bits_for_common_types() {
        assert_eq!(DataType::Float.bits(), Some(32));
        assert_eq!(DataType::Bool.bits(), Some(8));
        assert_eq!(DataType::Complex128.bits(), Some(128));
        assert!(DataType::Uint4.is_sub_byte());
        assert!(!DataType::Uint8.is_sub_byte());
    }
}
