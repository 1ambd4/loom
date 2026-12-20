# ONNX 字段读取与保真

[构建脚本](../../crates/loom-onnx/build.rs)用 protox 编译仓库内的 ONNX schema，无需安装 protoc。`DESCRIPTOR_ONNX_VERSION` 是 Loom 内嵌的 schema 版本；模型自身另有 `ir_version`（ONNX IR 版本）、`model_version`（作者设置的版本）和 `opset_import`。[查询 opset](../../crates/loom-onnx/src/opset_meta.rs)时必须带算子域。

## 字段存在性

`DynamicMessage::get_field_by_name` 对未设置的字段也可能返回默认值。用 `has_field_by_name` 判断消息或 `oneof` 成员是否存在，或通过 [`fields::message`](../../crates/loom-onnx/src/fields.rs) 读取实际存储的消息。

| 字段 | 读取规则 |
| --- | --- |
| `TensorProto.segment` | 只有消息存在才视为分段数据；见 [tensor.rs](../../crates/loom-onnx/src/tensor.rs)。 |
| `TypeProto.value` | 按 `tensor_type`、`sequence_type` 等成员名查询，不使用 `oneof` 名 `value`；见 [value.rs](../../crates/loom-ir/src/value.rs)。 |
| `Dimension.value` | 分别检查 `dim_value` 和 `dim_param`，区分数值、符号和未知维度。 |
| 张量类型的 `shape` | 缺少 `shape` 表示秩未知；存在但无维度表示标量。 |

对于不跟踪存在性的 proto3 普通标量，解码后无法区分显式默认值和省略字段。

## 往返验证

[`Model::serialize`](../../crates/loom-onnx/src/model.rs) 默认返回原始字节。库调用者用 `proto_mut()` 修改模型后，必须调用 `mark_dirty()` 才会重新编码；重编码结果不保证与输入逐字节一致。

从仓库根目录运行 `cargo run -p loom-onnx --example roundtrip -- example`。先确认所有模型都加载成功，再查看未修改模型是否原样返回，以及重新编码的结果再次解码、编码后是否稳定。
