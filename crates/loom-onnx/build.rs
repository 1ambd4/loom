//! 构建脚本：把 vendored 的 `onnx.proto3` 编译成 `FileDescriptorSet`，
//! 写进 `OUT_DIR`，供运行期 `include_bytes!` 嵌入二进制。
//!
//! 这里刻意**不使用 `prost-build`**：我们不需要为 ONNX 生成静态 Rust 结构体
//! （那样会绑定到某个固定版本，且无法表达"跨版本读取"）。只需要 descriptor，
//! 运行期通过 `prost-reflect` 走 `DynamicMessage`。
//!
//! 也刻意**不使用 `protoc`**：`protox` 是纯 Rust 实现，三端交叉编译都不需要外部工具链。

use prost::Message;
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let proto_dir = manifest_dir.join("proto");
    let proto_file = proto_dir.join("onnx.proto3");
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let out_file = out_dir.join("onnx_descriptor.bin");

    println!("cargo:rerun-if-changed=proto/onnx.proto3");
    println!("cargo:rerun-if-changed=build.rs");

    let file_descriptor_set = protox::compile([&proto_file], [&proto_dir])
        .unwrap_or_else(|error| panic!("failed to compile {}: {error}", proto_file.display()));

    std::fs::write(out_file, file_descriptor_set.encode_to_vec())
        .expect("failed to write descriptor");
}
