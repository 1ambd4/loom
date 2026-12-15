//! 用真实模型验证加载 + 往返保真。
//!
//! 用法：cargo run -p loom-onnx --example roundtrip -- <dir-or-file>...

use std::path::{Path, PathBuf};

use loom_onnx::Model;

fn collect(path: &Path, out: &mut Vec<PathBuf>) {
    if path.is_file() {
        if path.extension().is_some_and(|ext| ext == "onnx") {
            out.push(path.to_path_buf());
        }
        return;
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        collect(&entry.path(), out);
    }
}

fn main() {
    let mut files = Vec::new();
    for arg in std::env::args().skip(1) {
        collect(Path::new(&arg), &mut files);
    }
    files.sort();

    let mut ok = 0usize;
    let mut failed = Vec::new();
    let mut exact = 0usize;
    let mut reserialized_exact = 0usize;
    let mut reserialized_stable = 0usize;
    let mut total_bytes = 0u64;

    for file in &files {
        match Model::from_path(file) {
            Ok(model) => {
                ok += 1;
                total_bytes += model.raw_bytes().len() as u64;
                if model.serialize() == model.raw_bytes() {
                    exact += 1;
                }
                // 直接重编码（模拟"编辑后保存"）是否能做到幂等。
                use prost::Message as _;
                let reencoded = model.proto().encode_to_vec();
                if reencoded == *model.raw_bytes() {
                    reserialized_exact += 1;
                }
                let second = Model::from_bytes(reencoded.clone())
                    .map(|again| again.proto().encode_to_vec())
                    .unwrap_or_default();
                if second == reencoded {
                    reserialized_stable += 1;
                }
            }
            Err(error) => failed.push((file.clone(), error.to_string())),
        }
    }

    println!("files          : {}", files.len());
    println!("loaded ok      : {ok}");
    println!("failed         : {}", failed.len());
    println!(
        "total size     : {:.2} MiB",
        total_bytes as f64 / (1024.0 * 1024.0)
    );
    println!("serialize() == raw (dirty=false 保真): {exact}/{ok}");
    println!("re-encode == raw (纯编码能否对齐)    : {reserialized_exact}/{ok}");
    println!("re-encode 幂等                      : {reserialized_stable}/{ok}");
    for (file, error) in failed.iter().take(10) {
        println!("  FAIL {}: {error}", file.display());
    }
}
