# ONNX 字段读取与往返验证

## 版本字段

| 字段 | 含义 |
| --- | --- |
| `ModelProto.ir_version` | 整个模型采用的 ONNX IR 版本 |
| `ModelProto.opset_import` | 每个算子域使用的 opset 版本，查询时要带上域名 |
| `ModelProto.model_version` | 模型作者设置的版本号 |
| `DESCRIPTOR_ONNX_VERSION` | Loom 构建时内嵌的 schema 版本 |

[opset_meta.rs](../../crates/loom-onnx/src/opset_meta.rs) 负责归一化域名并查询版本。例如标准域和自定义域可以分别声明不同的 opset，不能用标准域的版本解释所有节点。

## 先判断字段是否存在

`DynamicMessage::get_field_by_name` 根据描述符查找字段。已定义的字段即使没有赋值，也可能读到默认值。读取消息或判断 `oneof` 的当前分支时，先调用 `has_field_by_name`。

| 位置 | 读取规则 | 误读后的表现 |
| --- | --- | --- |
| `TensorProto.segment` | 检查消息是否存在 | 普通张量被识别成分段数据 |
| `TypeProto.value` | 按 `tensor_type`、`sequence_type` 等成员名查询 | 用联合体名 `value` 查不到字段，类型显示为未知 |
| `Dimension.value` | 分别检查 `dim_value` 和 `dim_param` | 符号维度或未知维度被读成 0 |
| `Tensor.shape` | 先检查 `shape`，再读取维度列表 | 缺少形状信息的张量被读成标量 |

例如，存在且维度列表为空的 `shape` 表示标量，缺少 `shape` 表示秩未知。对于不跟踪存在性的 proto3 普通标量，显式写入默认值和省略字段在解码后无法区分。

实现和回归测试见 [tensor.rs](../../crates/loom-onnx/src/tensor.rs) 与 [value.rs](../../crates/loom-ir/src/value.rs)。

## 区分原样返回与重新编码

[Model::serialize](../../crates/loom-onnx/src/model.rs) 在模型未修改时返回原始字节。库调用者通过 `proto_mut()` 修改消息后必须调用 `mark_dirty()`，否则仍会得到旧内容。标记后会重新编码，字段顺序和默认值的表示可能改变。

在仓库根目录运行：

```sh
cargo test -p loom-onnx -p loom-ir
cargo run -p loom-onnx --example roundtrip -- example
```

[roundtrip](../../crates/loom-onnx/examples/roundtrip.rs) 递归读取示例目录。先确认加载成功数与文件数一致，再看三项结果。

- `serialize() == raw` 检查未修改模型是否原样返回。
- `re-encode == raw` 检查重新编码能否复现输入字节。
- `re-encode 幂等` 检查重新编码后的结果再次解码、编码是否稳定。
