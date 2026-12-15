//! 打印图的所有值及其角色/生产者，用于排查 issue。

fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("usage: dump_graph <model.onnx>");
    let model = loom_onnx::Model::from_path(&path).expect("load");
    let graph = loom_ir::Graph::from_model(&model).expect("ir");
    dump(&graph, 0);
}

fn dump(graph: &loom_ir::Graph, depth: usize) {
    let pad = "  ".repeat(depth);
    println!("{pad}graph '{}'", graph.name);
    for value in &graph.values {
        println!(
            "{pad}  {} {:<24} roles={:?} producer={:?} consumers={:?} ty={}",
            value.id,
            value.name,
            value.roles,
            value.producer.map(|n| n.0),
            value.consumers.iter().map(|n| n.0).collect::<Vec<_>>(),
            value.ty.display()
        );
    }
    for issue in &graph.issues {
        println!("{pad}  ISSUE {issue:?}");
    }
    for sub in &graph.subgraphs {
        dump(sub, depth + 1);
    }
}
