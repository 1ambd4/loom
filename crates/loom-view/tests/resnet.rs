//! README 示例的端到端回归测试，覆盖模型解析、节点配对与视图构建。
use std::path::Path;

use loom_ir::Graph;
use loom_onnx::Model;
use loom_view::{build_diff_view, DiffStatus, GraphView};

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
