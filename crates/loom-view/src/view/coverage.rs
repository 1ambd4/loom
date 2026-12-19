//! Detect data that the current structural comparison leaves unverified.

use std::collections::{BTreeMap, HashSet};

use loom_onnx::descriptor;
use loom_onnx::fields::{message, messages, stored};
use loom_onnx::tensor::{DataSource, DataType, TensorMeta};
use loom_onnx::Model;
use prost_reflect::{DynamicMessage, Kind, ReflectMessage, Value};

use crate::dto::{UncomparedKind as KindOfGap, UncomparedView};

pub(super) fn compare(
    left: &Model,
    right: &Model,
    invalid_functions: [usize; 2],
) -> Vec<UncomparedView> {
    let mut gaps = BTreeMap::<_, [usize; 2]>::new();
    for (side, model) in [left, right].into_iter().enumerate() {
        let mut add = |kind, count| {
            if count != 0 {
                gaps.entry(kind).or_default()[side] += count;
            }
        };
        add(KindOfGap::InvalidDefinitions, invalid_functions[side]);
        if let Ok(graph) = model.graph() {
            let mut names = HashSet::new();
            let dense = messages(graph, "initializer").map(Some);
            let sparse = messages(graph, "sparse_initializer").map(|p| message(p, "values"));
            for proto in dense.chain(sparse) {
                let name = proto
                    .and_then(|p| stored(p, "name"))
                    .and_then(Value::as_str);
                if !name.is_some_and(|name| !name.is_empty() && names.insert(name)) {
                    add(KindOfGap::InvalidDefinitions, 1);
                }
            }
        }
        scan(model.proto(), Scope::Model, &mut add);
    }
    gaps.into_iter()
        .map(|(kind, [left, right])| UncomparedView { kind, left, right })
        .collect()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Scope {
    Model,
    MainGraph,
    MainWeights,
    Function,
    Nested,
}

fn scan(proto: &DynamicMessage, scope: Scope, add: &mut impl FnMut(KindOfGap, usize)) {
    add(KindOfGap::UnknownFields, proto.unknown_fields().count());
    if proto.descriptor().full_name() == descriptor::TENSOR && scope != Scope::MainWeights {
        // External or segmented values in attributes and function bodies are
        // not read by the main graph initializer comparison.
        let unavailable = TensorMeta::from_proto(proto).is_ok_and(|meta| {
            matches!(meta.source, DataSource::External | DataSource::Segmented)
                || (meta.elements != 0 && meta.source == DataSource::Empty)
                || matches!(meta.data_type, DataType::Undefined | DataType::Unknown(_))
        });
        add(KindOfGap::TensorAttributeData, usize::from(unavailable));
    }
    for (field, value) in proto.fields() {
        if !matches!(field.kind(), Kind::Message(_)) {
            continue;
        }
        let count = || value.as_list().map_or(1, <[Value]>::len);
        let scope = match (scope, field.name()) {
            (Scope::Model, "training_info") => {
                add(KindOfGap::TrainingGraphs, count());
                continue;
            }
            (Scope::Model, "configuration") | (_, "device_configurations") => {
                add(KindOfGap::DeviceConfigurations, count());
                continue;
            }
            (Scope::Model, "graph") => Scope::MainGraph,
            (Scope::Model, "functions") => Scope::Function,
            (Scope::MainGraph, "initializer" | "sparse_initializer") => Scope::MainWeights,
            (Scope::Nested, "initializer" | "sparse_initializer") => {
                // The graph IR compares subgraph structure, not the data of
                // initializers inside it. Their bytes cannot be called equal.
                add(KindOfGap::NestedWeights, count());
                continue;
            }
            (Scope::MainGraph | Scope::Model, _) => Scope::Nested,
            (scope, _) => scope,
        };
        if let Some(child) = value.as_message() {
            scan(child, scope, add);
        } else if let Some(children) = value.as_list() {
            for child in children.iter().filter_map(Value::as_message) {
                scan(child, scope, add);
            }
        }
    }
}
