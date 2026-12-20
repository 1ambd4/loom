# Loom 架构

[loom-onnx](../../crates/loom-onnx/src/model.rs) 保留原始字节和解码后的 Protobuf 消息，详见[字段读取与保真](../research/03-proto-fidelity.md)。[loom-ir](../../crates/loom-ir/src/graph.rs) 为主图的算子和值建索引，记录生产者、输出槽位和消费者。权重数据仍由模型持有。

## 加载与渲染

[模型命令](../../client/src-tauri/src/commands/model.rs)在后台线程读取、解析和比较模型。`open_model` 和 `diff_models` 返回绘图与搜索用的摘要和会话编号，对比命令还返回差异。`node_detail` 和 `tensor_preview` 从当前会话按需读取详情，避免重新解析文件。开始加载新模型时会先释放旧工作区。[前端加载器](../../client/src/lib/useModelLoader.ts)取消选文件时保留当前工作区；加载失败时可以重试，也可以按上次成功的路径重新打开模型。

[性能分析](../../client/src-tauri/src/commands/profile.rs)通过 `read_profile` 让 Rust 解析和筛选 ONNX Runtime / Chrome trace 事件。前端用结构化结果[识别推理运行、关联图节点并汇总热点](../../client/src/lib/profiling.ts)。生成示例 trace 的方法见[示例说明](../../example/README.md)。

[loom-view](../../crates/loom-view/src/view.rs) 为两侧配对节点分配共享 ID，前端据此计算[双图布局](../research/01-netron-render.md)。同一对节点间的多条张量连接可合并成一条绘制路线，差异列表仍保留具体的输入槽位。修改返回字段时同步检查 [Rust DTO](../../crates/loom-view/src/dto.rs) 和 [TypeScript 类型](../../client/src/types/loom.ts)。

## 比较规则与范围

- [算子与连线](../../crates/loom-diff/src/diff.rs)：依次按深层签名、局部签名和算子域及类型寻找匹配，未配对的算子列为新增或删除。逐槽比较输入：图输入和权重按名称识别，内部张量按已配对的生产者及其输出槽位识别。内部张量改名本身不算改接，交换两个输入或改接另一个输出槽位会报告差异。图的输入输出按名称配对，比较类型与形状，并检查图输出是否改接。
- [权重](../../crates/loom-view/src/view/weights.rs)：独立于算子配对，按名称比较主图的 initializer。外部数据按各自模型所在目录解析路径，并分块比较引用区间；稀疏张量分别比较逻辑形状、存储值和索引。列出已确认的变化，并标出无法验证的部分。
- [本地函数](../../crates/loom-view/src/view/functions.rs)：按域、名称和重载配对，比较定义。

[比较范围](../../crates/loom-view/src/view/coverage.rs)列出未覆盖项，例如训练图、控制流子图的权重和无法识别的 Protobuf 字段。有未覆盖项、未验证权重或图问题时，界面不会显示「未发现差异」。对比过程不执行推理，也不判断模型行为是否等价。
