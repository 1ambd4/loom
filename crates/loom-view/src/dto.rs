//! 传给前端的 JSON 结构（DTO）。
//!
//! # 为什么 DTO 单独一层
//!
//! `loom-ir` / `loom-diff` 的类型是**内部表示**：ID 是整数、类型是枚举、
//! 属性值带原始 proto 痕迹。前端需要的是**已经排好序、已经格式化好、
//! 可以直接画**的数据。这一层把两者隔开，好处是：
//!
//! - 内部类型随便重构，只要这一层不变，前端不受影响；
//! - 前端不做任何推导（不算 op 分类、不算显示字符串、不做配对），
//!   看到的每个字段都是"直接可画"的。
//!
//! # 命名约定
//!
//! 所有结构 `serde` 默认 camelCase 以外的字段都保持 snake_case —— 前端
//! TypeScript 类型与这里逐字段对应（见 `client/src/types/loom.ts`），
//! 两边必须同时改。

use serde::Serialize;

/// 节点/边的差异状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffStatus {
    /// 两侧都有且结构相同。
    Same,
    /// 两侧都有但结构变了。
    Changed,
    /// 只在右侧（新增）。
    Added,
    /// 只在左侧（删除）。
    Removed,
}

impl DiffStatus {
    /// 无 diff 场景（单模型）用不到，统一给 `Same`。
    #[must_use]
    pub fn from_pair(same: bool) -> Self {
        if same {
            Self::Same
        } else {
            Self::Changed
        }
    }
}

/// 节点在图上扮演的角色。前端据此决定点击后的展示与图标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeKind {
    /// 真正的算子实例。
    Operator,
    /// 图输入（伪节点）。
    GraphInput,
    /// 图输出（伪节点）。
    GraphOutput,
    /// initializer / 常量（伪节点）。
    Initializer,
}

/// 一个值的引用（节点详情里用）。
#[derive(Debug, Clone, Serialize)]
pub struct ValueRef {
    /// 值的描述、语义和量化标注。
    pub description: String,
    pub denotation: String,
    pub quantization: Vec<MetaPair>,
    /// 值 ID（同一张图内唯一，例如 `v12`）。
    pub id: String,
    /// 原始名字；空串是合法的。
    pub name: String,
    /// 展示用类型，例如 `float32[1, 3, 224, 224]`；无类型信息时 `?`。
    pub ty: String,
    /// 若这是 initializer，其元信息。
    pub initializer: Option<TensorMetaView>,
    /// 该值是否同时是图输入（IR≥4 里 initializer 也会出现在 input）。
    pub is_graph_input: bool,
    /// 该值是否图输出。
    pub is_graph_output: bool,
}

/// 张量元信息及限长预览。
#[derive(Debug, Clone, Serialize)]
pub struct TensorMetaView {
    /// 张量属性在原始模型中的节点、属性、张量序号。
    pub location: Option<[usize; 3]>,
    /// 预览按行优先排列，保留大整数精度。
    pub preview: Option<Vec<String>>,
    /// Initializer / Constant / Tensor。
    pub category: String,
    /// 元素类型名，例如 `float32`。
    pub data_type: String,
    /// 形状。
    pub dims: Vec<i64>,
    /// 元素总数。
    pub elements: u64,
    /// Number of stored values for a sparse initializer (its preview is not dense).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sparse_values: Option<u64>,
    /// 数据来源：`raw_data` / `typed_data` / `external` / `segmented` / `empty`。
    pub source: String,
    /// 数据字节数（`string` 等无法估算时为 `null`）。
    pub byte_len: Option<u64>,
    /// 外部数据文件名（`source == "external"` 时）。
    pub external_file: Option<String>,
}

/// 一条属性。
#[derive(Debug, Clone, Serialize)]
pub struct AttrView {
    /// 属性说明。
    pub description: String,
    /// 张量属性的具体内容。
    pub tensors: Vec<TensorMetaView>,
    /// 属性名。
    pub name: String,
    /// 展示用值（已格式化，例如 `[1, 3, 224, 224]`、`<3 tensors>`）。
    pub value: String,
    /// 值的种类，用于前端上色/折叠：`float|int|string|tensor|subgraph|...`。
    pub kind: String,
}

/// 节点的完整详情（Inspector 面板用）。
#[derive(Debug, Clone, Serialize)]
pub struct NodeDetail {
    /// 匹配的算子定义版本。
    pub schema_version: Option<i64>,
    /// 按原始位置对齐，含可选空槽。
    pub input_names: Vec<String>,
    /// 输出参数名。
    pub output_names: Vec<String>,
    /// 角色。
    pub kind: NodeKind,
    /// `domain::op_type` 形式的算子标识。
    pub op_id: String,
    /// 算子名。
    pub op_type: String,
    /// 算子域（空串已归一化成 `ai.onnx`）。
    pub domain: String,
    /// 节点名（常为空）。
    pub name: String,
    /// `overload`（AI ONNX 1.17+）。
    pub overload: String,
    /// `doc_string`。
    pub doc_string: String,
    /// 输入槽位，`null` 表示该槽位为空（ONNX 用 `""` 表示可选输入缺省）。
    pub inputs: Vec<Option<ValueRef>>,
    /// 输出值。
    pub outputs: Vec<ValueRef>,
    /// 全部属性（**不截断**）。
    pub attributes: Vec<AttrView>,
    /// 带子图的属性数量（If/Loop/Scan/SequenceMap）。
    pub subgraph_count: usize,
    /// `metadata_props`（1.18+）。
    pub metadata: Vec<MetaPair>,
    /// 节点类型推断出的入/出 tensor 形状（来自 `value_info`），只有算子节点有。
    pub input_shapes: Vec<String>,
    /// 输出形状。
    pub output_shapes: Vec<String>,
}

/// 一条 key-value 元信息。
#[derive(Debug, Clone, Serialize)]
pub struct MetaPair {
    /// key。
    pub key: String,
    /// value。
    pub value: String,
}

/// 一个节点，前端直接画。
#[derive(Debug, Clone, Serialize)]
pub struct RenderNode<D = NodeDetail> {
    /// 稳定 ID：`n{index}` 算子 / `in:{name}` 图输入 / `out:{name}` 图输出 /
    /// `w:{name}` initializer。
    ///
    /// **diff 时两侧共享同一个 ID**，这样 `layoutUnion()` 能把它们当成同一个节点。
    pub id: String,
    /// 标题栏文字。
    pub label: String,
    /// Netron 配色分类，例如 `layer` / `activation` / `tensor`。
    pub category: Option<String>,
    /// 消费节点体内显示的常量行：`(槽位名, 文本)`。
    ///
    /// 这些不是属性，而是**输入槽位上的常量**（initializer，或被折叠掉的
    /// `Constant` 节点）。文本口径与 Netron 一致：非标量张量画形状
    /// `〈3×3×1×1〉`，标量画数值本身（过长截断加 `…`）。与 [`Self::args`]
    /// 独立，前端拿到后画在属性行之前。
    pub chips: Vec<(String, String)>,
    /// 与 `chips` 对齐的权重差异状态；normal/无差异的槽位不额外标色。
    #[serde(rename = "weightStatus")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub weight_status: Vec<DiffStatus>,
    /// 节点体里显示的全部属性行，顺序、内容与 `detail.attributes` 一致。
    pub args: Vec<(String, String)>,
    /// 差异高亮。
    pub status: DiffStatus,
    /// 角色。
    pub kind: NodeKind,
    /// 首屏只发送搜索和剖析所需的字段；完整视图仍可用于离线分析。
    pub detail: D,
}

/// The source of a visible card in its own model, independent of shared diff IDs.
#[derive(Debug, Clone, Copy)]
pub enum NodeLocation {
    Operator(loom_ir::NodeId),
    Value(loom_ir::ValueId, NodeKind),
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeSummary {
    pub name: String,
    pub op_type: String,
    #[serde(skip)]
    pub location: NodeLocation,
}

/// 一条有向边。
///
/// **刻意不带标签。** 边上的值名（`/visual/block51/.../Conv_output_0` 之类）
/// 又长又密，画在图上会盖住节点和连线；Netron 自己的前端也从不给边设标签。
/// 想知道某个值叫什么，选中节点看右侧详情面板即可。
///
/// 这不只是"别画"：grapher 会把 `label` 的宽高交给 dagre，dagre 会为标签
/// 预留空隙（`grapher.js` 的 `layout()`）。所以必须在建边时就不给 label，
/// 只在渲染时隐藏 `<text>` 会留下一片莫名的空白。
#[derive(Debug, Clone, Serialize)]
pub struct RenderEdge {
    /// 起点节点 ID。
    pub from: String,
    /// 终点节点 ID。
    pub to: String,
    /// 差异高亮。
    pub status: DiffStatus,
}

/// 图输入 / 图输出面板的条目。
#[derive(Debug, Clone, Serialize)]
pub struct GraphPort {
    /// 值 ID。
    pub id: String,
    /// 名字。
    pub name: String,
    /// 展示用类型。
    pub ty: String,
    /// 对应的伪节点 ID（点击时联动高亮）。
    pub node_id: String,
}

/// 图级别的统计。
#[derive(Debug, Clone, Default, Serialize)]
pub struct GraphStats {
    /// 实际画出来的算子节点数（不含伪节点；被折叠掉的 `Constant` 不计）。
    pub nodes: usize,
    /// 伪节点数（图输入 + 图输出 + 单独显示的 initializer）。
    ///
    /// 作为 chip 画进消费节点体内的 initializer 不计。
    pub virtual_nodes: usize,
    /// 边数。
    pub edges: usize,
    /// 图里的 initializer 总数（包含画成 chip 的那些）。
    pub initializers: usize,
    /// 子图数（不递归展开）。
    pub subgraphs: usize,
}

/// 模型元信息（文件级）。
#[derive(Debug, Clone, Serialize)]
pub struct ModelMeta {
    /// 打开时的文件路径；内存加载时为 `null`。
    pub path: Option<String>,
    /// 文件名（不含目录）。
    pub file_name: String,
    /// 文件字节数。
    pub size: u64,
    /// IR 版本。
    pub ir_version: i64,
    /// `model_version`（标准字段）。
    pub model_version: i64,
    /// `producer_name`。
    pub producer: String,
    /// `producer_version`。
    pub producer_version: String,
    /// `domain`。
    pub domain: String,
    /// `doc_string`。
    pub doc_string: String,
    /// `metadata_props`（标准字段，非 oracle 那种私货）。
    pub metadata: Vec<MetaPair>,
    /// `opset_import` 列表。
    pub opsets: Vec<OpsetView>,
    /// 模型里 local function 的数量。
    pub function_count: usize,
    /// 顶层图名字。
    pub graph_name: String,
}

/// 一个 opset 导入。
#[derive(Debug, Clone, Serialize)]
pub struct OpsetView {
    /// 域（空串已归一化成 `ai.onnx`）。
    pub domain: String,
    /// 展示用域名（默认域显示为 `ai.onnx`）。
    pub display_domain: String,
    /// 版本号。
    pub version: i64,
}

/// 图本身的信息。
#[derive(Debug, Clone, Serialize)]
pub struct GraphInfo {
    /// 图名。
    pub name: String,
    /// `doc_string`。
    pub doc_string: String,
    /// `metadata_props`。
    pub metadata: Vec<MetaPair>,
    /// 结构性问题数量。
    pub issue_count: usize,
}

/// 图里的一个结构性问题。
#[derive(Debug, Clone, Serialize)]
pub struct IssueView {
    /// 问题种类：`unknown_input` / `duplicate_producer` / `unproduced_output` / `initializer_conflict`。
    pub kind: String,
    /// 人读的描述。
    pub message: String,
}

/// 一整张图的视图（单模型页）。
#[derive(Debug, Clone, Serialize)]
pub struct GraphView<D = NodeDetail> {
    /// 模型元信息。
    pub meta: ModelMeta,
    /// 图元信息。
    pub graph: GraphInfo,
    /// 节点（含伪节点）。
    pub nodes: Vec<RenderNode<D>>,
    /// 边。
    pub edges: Vec<RenderEdge>,
    /// 图输入。
    pub inputs: Vec<GraphPort>,
    /// 图输出。
    pub outputs: Vec<GraphPort>,
    /// 结构性问题。
    pub issues: Vec<IssueView>,
    /// 统计。
    pub stats: GraphStats,
}

// ---------------------------------------------------------------------------
// diff
// ---------------------------------------------------------------------------

/// 配对方式（"为什么这两个节点被认为是同一个"）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchKind {
    /// 图输入/输出按名字配对。
    Anchor,
    /// 输入子树完全同构。
    Exact,
    /// 算子、节点名和有序的输入输出张量名在两边唯一对应。
    Named,
    /// 算子与属性相同、拓扑变了。
    Local,
    /// 兜底：同算子类型。
    OpType,
}

/// 一条属性变化。
#[derive(Debug, Clone, Serialize)]
pub struct AttrChangeView {
    /// 属性名。
    pub name: String,
    /// 左侧值；`null` 表示左侧没有这个属性。
    pub left: Option<String>,
    /// 右侧值。
    pub right: Option<String>,
}

/// 一个输入槽位的变化。
#[derive(Debug, Clone, Serialize)]
pub struct InputChangeView {
    /// 原始槽位号（从 0 开始）。
    pub slot: u32,
    pub left: Option<ValueSourceView>,
    pub right: Option<ValueSourceView>,
}

/// 连接的起点，包含足够的信息来区分同类来源和同一生产者的多个输出。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ValueSourceView {
    GraphInput {
        name: String,
    },
    Initializer {
        name: String,
    },
    OuterScope {
        name: String,
    },
    Missing {
        name: String,
    },
    Produced {
        name: String,
        node: String,
        output_slot: Option<u32>,
    },
}

/// 一对配对节点的变化详情。
#[derive(Debug, Clone, Serialize)]
pub struct NodeChangeView {
    /// 共享 ID（`n{left_index}`）。
    pub id: String,
    /// 配对方式。
    pub method: MatchKind,
    /// 左侧节点 ID。
    pub left: String,
    /// 右侧节点 ID。
    pub right: String,
    /// 算子名是否变了。
    pub op_type_changed: bool,
    /// 左侧算子名。
    pub left_op: String,
    /// 右侧算子名。
    pub right_op: String,
    /// 输入槽位数量是否变了。
    pub input_count_changed: bool,
    /// 输出数量是否变了。
    pub output_count_changed: bool,
    /// 属性变化。
    pub attributes: Vec<AttrChangeView>,
    /// 输入来源变化。
    pub inputs: Vec<InputChangeView>,
}

/// 一个图输入/输出的变化。
#[derive(Debug, Clone, Serialize)]
pub struct PortChangeView {
    /// 名字。
    pub name: String,
    /// 左侧类型；`null` 表示左侧没有。
    pub left: Option<String>,
    /// 右侧类型。
    pub right: Option<String>,
    /// 同名图输出改接时的来源差异。
    pub source: Option<PortSourceChangeView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PortSourceChangeView {
    pub left: Option<ValueSourceView>,
    pub right: Option<ValueSourceView>,
}

/// diff 的统计。
///
/// # 两套计数为什么要分开
///
/// 图上画的东西有两类：**算子节点**（`NodeKind::Operator`）和**伪节点**
/// （图输入 / 图输出 / initializer）。`Diff` 只比较算子节点，所以
/// [`Diff::counts`] 数出来的 `added` / `removed` 也只含算子。
///
/// 但图输入输出和权重同样是用户会关心的结构变化：删掉一个权重、改了一个
/// 输入名，图上都该标色。于是视图层会额外给伪节点打 `added` / `removed`，
/// 这部分数量与算子计数是**两套口径**，混在一个数字里就会自相矛盾
/// （典型症状：摘要写"删除 0"，下面却列出 3 个删除节点）。
///
/// 所以这里拆成两组字段，前端也分两块展示。
#[derive(Debug, Clone, Default, Serialize)]
pub struct DiffSummary {
    /// 相同算子节点数。
    pub same: usize,
    /// 结构变化的算子节点数。
    pub changed: usize,
    /// 只在左侧的算子节点数。
    pub removed: usize,
    /// 只在右侧的算子节点数。
    pub added: usize,
    /// 只在左侧的伪节点数（图输入 / 图输出 / initializer）。
    pub removed_values: usize,
    /// 只在右侧的伪节点数。
    pub added_values: usize,
    /// 比较范围内没有检测到差异，也没有未验证的项目。
    pub empty: bool,
    /// 两侧主图中会影响比较的结构问题总数。
    pub graph_issues: usize,
    /// 图输入变化。
    pub inputs: Vec<PortChangeView>,
    /// 图输出变化。
    pub outputs: Vec<PortChangeView>,
    /// 左右模型元信息里值得提醒的差异（例如 opset 版本不同）。
    pub meta_notes: Vec<MetaNote>,
    /// Present in one or both models but outside the verified comparison.
    pub uncompared: Vec<UncomparedView>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UncomparedKind {
    TrainingGraphs,
    DeviceConfigurations,
    NestedWeights,
    TensorAttributeData,
    UnknownFields,
    InvalidDefinitions,
}

#[derive(Debug, Clone, Serialize)]
pub struct UncomparedView {
    pub kind: UncomparedKind,
    pub left: usize,
    pub right: usize,
}

/// Metadata differences carry raw values so the frontend can translate the message.
#[derive(Debug, Clone, Serialize)]
pub struct MetaNote {
    pub kind: MetaNoteKind,
    pub name: Option<String>,
    pub left: Option<String>,
    pub right: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MetaNoteKind {
    IrVersion,
    Opset,
    ModelVersion,
    MetadataProps,
}

/// 双模型对比的完整视图。
#[derive(Debug, Clone, Serialize)]
pub struct DiffView<D = NodeDetail> {
    /// 左侧图的视图（已带 diff 状态）。
    pub left: GraphView<D>,
    /// 右侧图的视图（已带 diff 状态）。
    pub right: GraphView<D>,
    /// 统计。
    pub summary: DiffSummary,
    /// 变化节点的详情（只含 changed 的配对；same 不进这里）。
    pub changes: Vec<NodeChangeView>,
    /// 参数差异单独成表；主图只保留计算节点和 I/O，不再为每个权重画卡片。
    pub weights: Vec<WeightDiffView>,
    /// Local FunctionProto declarations, matched independently of file order.
    pub functions: Vec<FunctionDiffView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FunctionDiffView {
    pub domain: String,
    pub name: String,
    pub overload: String,
    pub status: DiffStatus,
}

/// 一张独立于计算图的参数卡片：只列有差异的 initializer。
#[derive(Debug, Clone, Serialize)]
pub struct WeightDiffView {
    /// 两侧统一的稳定键，用于列表选中。
    pub id: String,
    /// ONNX 中的张量名；与消费算子里的 chip 对应。
    pub name: String,
    /// 新增、删除或修改。
    pub status: DiffStatus,
    /// 数值内容是否已经完成比较。无法读取外部数据时仍列出该权重，避免静默漏报。
    pub verification: WeightVerification,
    /// Changed sparse components, independently of shape/storage changes.
    pub sparse_changes: Vec<SparseChange>,
    pub unverified_sparse_parts: Vec<SparseChange>,
    /// 左侧（删除时为空）。
    pub left: Option<WeightTensorView>,
    /// 右侧（新增时为空）。
    pub right: Option<WeightTensorView>,
    /// 只包含仍存在于主图中的消费算子；点击可定位到该算子。
    pub consumers: Vec<WeightConsumerView>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SparseChange {
    Values,
    Indices,
}

/// 权重内容比较的可信度。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WeightVerification {
    /// 已根据内联数据或外部文件内容完成比较。
    Verified,
    /// 已确认有变化，但另一个稀疏组成部分未能核实。
    Partial,
    /// 只能比较元信息；该项按潜在变化列出。
    Unverified,
}

/// 一张权重的类型、形状和一段有界的数值预览。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeightTensorView {
    /// 展示用 dtype。
    pub data_type: String,
    /// 原始形状（空数组表示标量）。
    pub dims: Vec<i64>,
    /// A sparse initializer's preview contains only its stored values.
    pub sparse: bool,
    /// 可解码的紧凑内联数值预览，最多 4 个值；外部、空或未知编码不读取数据。
    pub preview: Option<Vec<String>>,
    /// 总量超过预览长度；不把整张权重展开到前端。
    pub has_more: bool,
}

/// 一个消费此权重的可见算子。
#[derive(Debug, Clone, Serialize)]
pub struct WeightConsumerView {
    /// 配对后的共享算子 ID；与图卡片一致。
    pub node_id: String,
    /// 算子类型（如 Conv）。
    pub op_type: String,
}
