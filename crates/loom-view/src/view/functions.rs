//! Compare declared functions, not just the operator references in the main graph.

use std::collections::{BTreeMap, BTreeSet};

use loom_onnx::fields::{messages, stored};
use loom_onnx::opset_meta::canonical_domain;
use loom_onnx::Model;
use prost_reflect::{DynamicMessage, Value};

use crate::dto::{DiffStatus, FunctionDiffView};

type FunctionId<'a> = (&'a str, &'a str, &'a str);

fn text<'a>(proto: &'a DynamicMessage, field: &str) -> &'a str {
    stored(proto, field)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn index(model: &Model) -> (BTreeMap<FunctionId<'_>, Option<&DynamicMessage>>, usize) {
    let mut functions = BTreeMap::new();
    let mut invalid = 0;
    for function in messages(model.proto(), "functions") {
        let id = (
            canonical_domain(text(function, "domain")),
            text(function, "name"),
            text(function, "overload"),
        );
        if id.1.is_empty() {
            invalid += 1;
            continue;
        }
        if functions.insert(id, Some(function)).is_some() {
            functions.insert(id, None); // An ambiguous definition cannot be paired.
            invalid += 1;
        }
    }
    (functions, invalid)
}

pub(super) fn compare(left: &Model, right: &Model) -> (Vec<FunctionDiffView>, [usize; 2]) {
    let (left, left_invalid) = index(left);
    let (right, right_invalid) = index(right);
    let mut changes = Vec::new();
    for id @ (domain, name, overload) in left
        .keys()
        .chain(right.keys())
        .copied()
        .collect::<BTreeSet<_>>()
    {
        let status = match (left.get(&id), right.get(&id)) {
            (Some(Some(l)), Some(Some(r))) if !same_message(l, r) => DiffStatus::Changed,
            (Some(Some(_)), None) => DiffStatus::Removed,
            (None, Some(Some(_))) => DiffStatus::Added,
            _ => continue,
        };
        changes.push(FunctionDiffView {
            domain: domain.into(),
            name: name.into(),
            overload: overload.into(),
            status,
        });
    }
    (changes, [left_invalid, right_invalid])
}

// Compare decoded fields in place. This handles protobuf field order, retains
// positional inputs/outputs and bytes, and does not duplicate large literals.
fn same_message(left: &DynamicMessage, right: &DynamicMessage) -> bool {
    // Empty domain and ai.onnx denote the same operator domain. The field is
    // otherwise ordinary, including for references deeper in the function.
    if canonical_domain(text(left, "domain")) != canonical_domain(text(right, "domain")) {
        return false;
    }
    let fields =
        |proto: &DynamicMessage| proto.fields().filter(|(f, _)| f.name() != "domain").count();
    fields(left) == fields(right)
        && left
            .fields()
            .filter(|(f, _)| f.name() != "domain")
            .all(|(field, value)| {
                right.has_field(&field) && same_value(value, &right.get_field(&field), field.name())
            })
}

fn same_value(left: &Value, right: &Value, field: &str) -> bool {
    match (left, right) {
        (Value::F32(l), Value::F32(r)) => l.to_bits() == r.to_bits(),
        (Value::F64(l), Value::F64(r)) => l.to_bits() == r.to_bits(),
        (Value::Message(l), Value::Message(r)) => same_message(l, r),
        (Value::List(l), Value::List(r)) => {
            if l.len() != r.len() {
                return false;
            }
            // These repeated fields represent named sets. Positional lists,
            // including nodes, graph outputs and slots, retain their order.
            let key = match field {
                "opset_import" => Some("domain"),
                "metadata_props" | "external_data" | "quant_parameter_tensor_names" => Some("key"),
                "attribute" | "attribute_proto" | "value_info" | "initializer" => Some("name"),
                _ => None,
            };
            if let Some(key) = key {
                return match (ordered(l, key), ordered(r, key)) {
                    (Some(lm), Some(rm)) if lm.len() == l.len() && rm.len() == r.len() => lm
                        .iter()
                        .all(|(name, item)| rm.get(name).is_some_and(|r| same_value(item, r, ""))),
                    _ => l.iter().zip(r).all(|(l, r)| same_value(l, r, "")),
                };
            }
            l.iter().zip(r).all(|(l, r)| same_value(l, r, ""))
        }
        _ => left == right,
    }
}

fn ordered<'a>(items: &'a [Value], field: &str) -> Option<BTreeMap<&'a str, &'a Value>> {
    items
        .iter()
        .map(|item| sort_key(item, field).map(|name| (name, item)))
        .collect()
}

fn sort_key<'a>(item: &'a Value, field: &str) -> Option<&'a str> {
    if let Some(proto) = item.as_message() {
        let key = text(proto, field);
        Some(if field == "domain" {
            canonical_domain(key)
        } else {
            key
        })
    } else {
        // FunctionProto.attribute contains names, NodeProto.attribute contains messages.
        item.as_str()
    }
}
