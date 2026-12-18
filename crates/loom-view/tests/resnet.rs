//! README 示例的端到端回归测试，覆盖模型解析、节点配对与视图构建。
use std::path::Path;

use loom_ir::Graph;
use loom_onnx::Model;
use loom_view::{build_diff_summary, build_diff_view, DetailIndex, DiffStatus, GraphView};

fn load(name: &str) -> (Model, Graph) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../example")
        .join(name);
    let model = Model::from_path(path).unwrap();
    let graph = Graph::from_model(&model).unwrap();
    assert!(graph.issues.is_empty());
    (model, graph)
}

fn labels(graph: &GraphView, status: DiffStatus) -> Vec<&str> {
    graph
        .nodes
        .iter()
        .filter(|n| n.status == status)
        .map(|n| n.label.as_str())
        .collect()
}

#[test]
fn resnet_replaces_one_relu_and_preserves_weights() {
    let (original, left) = load("mini-resnet-332.onnx");
    let (modified, right) = load("mini-resnet-332-modified.onnx");
    let diff = loom_diff::diff(&left, &right);
    let view = build_diff_view(&original, &left, &modified, &right, &diff).unwrap();
    assert_eq!((view.left.stats.nodes, view.right.stats.nodes), (332, 333));
    assert_eq!(labels(&view.left, DiffStatus::Removed), ["Relu"]);
    assert_eq!(labels(&view.right, DiffStatus::Added), ["Sigmoid", "Mul"]);
    assert!(view.weights.is_empty());
}

#[test]
fn compact_comparison_keeps_each_sides_own_inspector_data() {
    let (original, left) = load("mini-resnet-332.onnx");
    let (modified, right) = load("mini-resnet-332-modified.onnx");
    let diff = loom_diff::diff(&left, &right);
    let summary = build_diff_summary(&original, &left, &modified, &right, &diff).unwrap();
    let full = build_diff_view(&original, &left, &modified, &right, &diff).unwrap();
    for (model, graph, compact, complete) in [
        (&original, &left, &summary.left, &full.left),
        (&modified, &right, &summary.right, &full.right),
    ] {
        let index = DetailIndex::new(model);
        assert_eq!(compact.nodes.len(), complete.nodes.len());
        for (card, expected) in compact.nodes.iter().zip(&complete.nodes) {
            assert_eq!(card.id, expected.id);
            assert_eq!(card.args, expected.args);
            assert_eq!(card.detail.name, expected.detail.name);
            assert_eq!(card.detail.op_type, expected.detail.op_type);
            let detail = index.detail(graph, card.detail.location).unwrap();
            assert_eq!(
                serde_json::to_value(detail).unwrap(),
                serde_json::to_value(&expected.detail).unwrap()
            );
        }
    }
    let compact_bytes = serde_json::to_vec(&summary).unwrap().len();
    let full_bytes = serde_json::to_vec(&full).unwrap().len();
    assert!(
        compact_bytes < full_bytes / 2,
        "first view: {compact_bytes} bytes vs {full_bytes}"
    );
}
