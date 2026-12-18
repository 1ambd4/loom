fn main() {
    let path = std::env::args().nth(1).unwrap();
    let t0 = std::time::Instant::now();
    let bytes = std::fs::read(&path).unwrap();
    println!(
        "read          {:>8.1} ms  ({} bytes)",
        t0.elapsed().as_secs_f64() * 1000.0,
        bytes.len()
    );
    let t = std::time::Instant::now();
    let model = loom_onnx::Model::from_bytes(bytes).unwrap();
    println!(
        "from_bytes    {:>8.1} ms",
        t.elapsed().as_secs_f64() * 1000.0
    );
    let t = std::time::Instant::now();
    let graph = loom_ir::Graph::from_model(&model).unwrap();
    println!(
        "ir build      {:>8.1} ms  ({} nodes, {} values)",
        t.elapsed().as_secs_f64() * 1000.0,
        graph.nodes.len(),
        graph.values.len()
    );
    let t = std::time::Instant::now();
    let view = loom_view::build_graph_view(&model, &graph).unwrap();
    println!(
        "graph view    {:>8.1} ms",
        t.elapsed().as_secs_f64() * 1000.0
    );
    let t = std::time::Instant::now();
    let json = serde_json::to_string(&view).unwrap();
    println!(
        "serialize     {:>8.1} ms  ({} bytes json)",
        t.elapsed().as_secs_f64() * 1000.0,
        json.len()
    );
    println!(
        "TOTAL         {:>8.1} ms",
        t0.elapsed().as_secs_f64() * 1000.0
    );

    let t = std::time::Instant::now();
    let summary = loom_view::build_graph_summary(&model, &graph).unwrap();
    let build_ms = t.elapsed().as_secs_f64() * 1000.0;
    let t = std::time::Instant::now();
    let compact = serde_json::to_vec(&summary).unwrap();
    println!(
        "desktop view  {build_ms:>8.1} ms build + {:.1} ms serialize ({} bytes json)",
        t.elapsed().as_secs_f64() * 1000.0,
        compact.len()
    );
}
