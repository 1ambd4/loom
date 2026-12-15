//! 用真实模型验证 IR 构建：统计节点/值/边/子图/issue。

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    assert!(!args.is_empty(), "usage: ir_stats <model.onnx> [more...]");
    for path in args {
        let model = loom_onnx::Model::from_path(&path).expect("load model");
        println!("== {path}");
        println!("   ir_version    : {}", model.ir_version());
        println!(
            "   producer      : {} {}",
            model.producer_name(),
            model.producer_version()
        );
        println!("   model_version : {}", model.model_version());
        println!(
            "   opsets        : {:?}",
            model
                .opsets()
                .iter()
                .map(|o| (o.domain.clone(), o.version))
                .collect::<Vec<_>>()
        );
        println!("   functions     : {}", model.function_count());

        let graph = loom_ir::Graph::from_model(&model).expect("build ir");
        print_graph(&graph, 1);
    }
}

fn print_graph(graph: &loom_ir::Graph, depth: usize) {
    let pad = "  ".repeat(depth);
    println!(
        "{pad}graph '{}': {} nodes, {} values, {} edges, {} subgraphs, {} issues",
        graph.name,
        graph.nodes.len(),
        graph.values.len(),
        graph.edges.len(),
        graph.subgraphs.len(),
        graph.issues.len()
    );
    for issue in &graph.issues {
        println!("{pad}  ISSUE {issue:?}");
    }
    if depth > 2 {
        return;
    }
    for node in graph.nodes.iter().take(40) {
        let ins: Vec<String> = node
            .inputs
            .iter()
            .map(|v| match v {
                Some(v) => graph
                    .value(*v)
                    .map(|v| v.display_name())
                    .unwrap_or_default(),
                None => "-".to_owned(),
            })
            .collect();
        let outs: Vec<String> = node
            .outputs
            .iter()
            .map(|v| {
                graph
                    .value(*v)
                    .map(|v| v.display_name())
                    .unwrap_or_default()
            })
            .collect();
        println!(
            "{pad}  [{:>3}] {:<10} {} -> {}",
            node.id.0,
            node.op_id(),
            ins.join(", "),
            outs.join(", ")
        );
    }
    for sub in &graph.subgraphs {
        print_graph(sub, depth + 1);
    }
}
