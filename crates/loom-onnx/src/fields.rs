//! 借用 protobuf 中实际存储的字段。未设置的字段可能返回临时的默认值。

use prost_reflect::{DynamicMessage, Value};
use std::borrow::Cow;

pub fn stored<'a>(proto: &'a DynamicMessage, name: &str) -> Option<&'a Value> {
    match proto.get_field_by_name(name)? {
        Cow::Borrowed(value) => Some(value),
        Cow::Owned(_) => None,
    }
}

pub fn message<'a>(proto: &'a DynamicMessage, name: &str) -> Option<&'a DynamicMessage> {
    stored(proto, name)?.as_message()
}

pub fn list<'a>(proto: &'a DynamicMessage, name: &str) -> &'a [Value] {
    match stored(proto, name) {
        Some(Value::List(values)) => values,
        _ => &[],
    }
}

pub fn messages<'a>(
    proto: &'a DynamicMessage,
    name: &str,
) -> impl Iterator<Item = &'a DynamicMessage> {
    list(proto, name).iter().filter_map(Value::as_message)
}
