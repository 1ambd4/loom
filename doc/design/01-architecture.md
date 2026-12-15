# 从 ONNX 文件到双图对比

[模型命令](../../client/src-tauri/src/commands/model.rs)是两条路径的入口。每次调用都从文件重新构建模型和图，命令之间没有共享的模型缓存。

| Tauri 命令 | 输入 | Rust 处理过程 | 前端收到的结果 |
| --- | --- | --- | --- |
| `open_model` | 一个文件路径 | 解析模型，构建图，生成单侧视图 | `GraphView` |
| `diff_models` | 左、右文件路径 | 分别构建图，配对节点，汇总差异与布局数据 | `DiffView` |

## 模型和图各自保存什么

[loom-onnx](../../crates/loom-onnx/src/model.rs) 保留文件原始字节与动态 Protobuf 消息。构建时 [build.rs](../../crates/loom-onnx/build.rs) 用 protox 编译仓库内的 ONNX schema，无需单独安装 protoc。模型的 `ir_version`、各域的 opset 和 Loom 内嵌的 schema 版本分别描述不同信息，详见[字段与版本](../research/03-proto-fidelity.md)。

[loom-ir](../../crates/loom-ir/src/graph.rs) 为算子和值分配 `NodeId` 与 `ValueId`。沿值的生产者和消费者可以双向遍历图。图中保留权重的类型、维度和存储信息，实际数据由模型持有。因此构建对比视图时需要同时传入模型和图。

## 两个算子如何配对

[签名](../../crates/loom-diff/src/signature.rs)描述算子、属性和输入槽位的来源种类。深层签名还包含上游生产者的信息。[配对算法](../../crates/loom-diff/src/diff.rs)分步缩小候选范围。

1. 先配对签名完全一致的节点。
2. 对重复出现的同类算子，利用已配对的生产者和消费者消除歧义，保证一对一匹配。
3. 如果拓扑关系足以确定对应的同类算子，记录属性或输入变化。证据不足的候选分别列为删除和新增。

因此，重复分支中出现一对新增和删除时，排查应从相邻节点的配对关系入手。图输入输出还要单独检查类型与形状，例如同名输入从标量变成一维张量也会产生差异。

## 为什么算子没变，权重仍有差异

权重内容不参与节点签名。[loom-view](../../crates/loom-view/src/view.rs) 在配对完成后用 [`weight_changes`](../../crates/loom-view/src/view/weights.rs) 按名称对齐主图的 initializer。仅修改卷积权重时，卷积算子可以保持原配对，权重报告中会出现一条变化记录。

| 数据 | 比较方式 |
| --- | --- |
| 基本信息 | 检查类型、形状、元素数、数据来源、字节长度和图输出身份 |
| 内联数据 | 两侧都能解码时比较完整内容，界面最多预览前四个值 |
| 外部数据 | 相对各自模型目录解析文件，按偏移和长度分块比较内容 |
| 分段、缺失外部文件或未知编码 | 标记为“内容未验证”，按潜在变化列出 |

算子、值和权重有各自的统计口径。查看整体变化时还要检查输入输出、权重列表和模型元数据。模型元数据单独写入 `meta_notes`，不参与 `summary.empty` 的计算。

## 视图与渲染的边界

Rust 为配对节点生成共享 ID，权重报告也用这些 ID 指向消费算子。常规权重显示在算子的输入行，符合折叠条件的常量也会并入输入行。对比时有变化的 `Constant` 保留为独立节点。

修改返回字段时同步检查 [Rust DTO](../../crates/loom-view/src/dto.rs) 和 [TypeScript 类型](../../client/src/types/loom.ts)。前端在实际字体和窗口环境中测量节点，再计算[并集布局](../research/01-netron-render.md)。

从仓库根目录运行 `cargo test -p loom-diff -p loom-view`，可单独验证节点配对、权重比较和视图汇总。
