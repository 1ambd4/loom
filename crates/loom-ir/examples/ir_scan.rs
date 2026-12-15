//! 扫描一个目录下所有 .onnx，验证 IR 构建不 panic、统计规模。
//!
//! 用法：ir_scan <dir> [--verbose]

use std::path::{Path, PathBuf};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let root = args.first().expect("usage: ir_scan <dir> [--verbose]");
    let verbose = args.iter().any(|arg| arg == "--verbose");

    let mut files: Vec<PathBuf> = Vec::new();
    collect(Path::new(root), &mut files);
    files.sort();

    let mut loaded = 0usize;
    let mut failed = 0usize;
    let mut total_nodes = 0usize;
    let mut total_values = 0usize;
    let mut max_nodes = 0usize;
    let mut max_nodes_path = String::new();
    let mut with_subgraphs = 0usize;
    let mut with_issues = 0usize;
    let mut total_issues = 0usize;
    let mut max_depth = 0usize;

    for path in &files {
        let display = path.display().to_string();
        let model = match loom_onnx::Model::from_path(path) {
            Ok(model) => model,
            Err(_error) => {
                failed += 1;
                continue;
            }
        };
        match loom_ir::Graph::from_model(&model) {
            Ok(graph) => {
                loaded += 1;
                let (nodes, values, issues, depth) = walk(&graph);
                total_nodes += nodes;
                total_values += values;
                total_issues += issues;
                if !graph.subgraphs.is_empty() {
                    with_subgraphs += 1;
                }
                if issues > 0 {
                    with_issues += 1;
                    if verbose {
                        println!("ISSUES {display}: {issues}");
                    }
                }
                max_depth = max_depth.max(depth);
                if nodes > max_nodes {
                    max_nodes = nodes;
                    max_nodes_path = display.clone();
                }
                if verbose {
                    println!(
                        "ok  {display}: {nodes} nodes, {values} values, {} subgraphs, {issues} issues",
                        graph.subgraphs.len()
                    );
                }
            }
            Err(error) => {
                failed += 1;
                println!("IR-FAIL {display}: {error}");
            }
        }
    }

    println!("files          : {}", files.len());
    println!("ir built       : {loaded}");
    println!("failed         : {failed}");
    println!("total nodes    : {total_nodes}");
    println!("total values   : {total_values}");
    println!("with subgraphs : {with_subgraphs}");
    println!("with issues    : {with_issues} ({total_issues} issues)");
    println!("max subgraph depth: {max_depth}");
    println!("largest graph  : {max_nodes} nodes ({max_nodes_path})");
}

/// 递归统计（含子图）。
fn walk(graph: &loom_ir::Graph) -> (usize, usize, usize, usize) {
    let mut nodes = graph.nodes.len();
    let mut values = graph.values.len();
    let mut issues = graph.issues.len();
    let mut depth = 1usize;
    for sub in &graph.subgraphs {
        let (sub_nodes, sub_values, sub_issues, sub_depth) = walk(sub);
        nodes += sub_nodes;
        values += sub_values;
        issues += sub_issues;
        depth = depth.max(sub_depth + 1);
    }
    (nodes, values, issues, depth)
}

fn collect(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "onnx") {
            out.push(path);
        }
    }
}
