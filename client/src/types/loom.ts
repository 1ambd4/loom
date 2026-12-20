/**
 * Rust DTO 的 TypeScript 镜像。
 *
 * 这一层的唯一职责是**逐字段对应** `crates/loom-view/src/dto.rs` 里 `Serialize`
 * 出去的结构体，以及 `client/src-tauri/src/commands/build_info.rs` 里的
 * `BuildInfo`。前端不做任何推导（不猜算子分类、不拼显示字符串），后端给什么
 * 就画什么，所以这里既不加字段也不改字段名。
 *
 * # 命名契约
 *
 * - dto.rs 里的结构体**都没有** `#[serde(rename_all)]`，字段名序列化后仍是
 *   snake_case（`is_graph_input`、`op_type`、`doc_string`、`input_shapes` …）。
 *   TS 侧因此也必须写 snake_case —— 这里不做任何 camelCase 转换，也不允许
 *   在消费端手动改名。
 * - 三个枚举反过来有 `rename_all`：`DiffStatus` / `NodeKind` / `MatchKind`
 *   的字符串字面量就是下面 `type` 里列的联合成员。
 * - `Option<T>` 经 serde 序列化为 `null`（而非 `undefined`），所以全部写成
 *   `T | null`；判空统一用 `=== null`，别用 falsy 判断，`false` / `0` / `""`
 *   都是合法的业务值。
 * - `Vec<(String, String)>` 序列化为 `[string, string][]`（数组而非对象）。
 *
 * # 改动规则
 *
 * dto.rs 改一边就**必须**同时改这里：字段增删、类型变化、枚举成员变化都算。
 * 反过来也一样 —— 这里不能出现 dto.rs 里没有的字段，否则运行时必然拿不到值。
 * 没有任何编译期机制校验这层对应关系，只能靠人。
 */

// ---------------------------------------------------------------------------
// Trace 导入（对应 loom-view/src/profile.rs）
// ---------------------------------------------------------------------------

/** ORT/Chrome complete event, with timestamps and durations in microseconds. */
export interface TraceEvent {
  /** Index in the original event array, including ignored events. */
  id: number;
  name: string;
  cat: string;
  pid: number | string | null;
  tid: number | string | null;
  ts: number;
  dur: number;
  args: Record<string, unknown>;
}

/** Parsed trace from loom_view::profile, before graph-specific analysis. */
export interface ProfileTrace {
  events: TraceEvent[];
  ignored: number;
}

// ---------------------------------------------------------------------------
// 单模型视图（对应 dto.rs 上半部分）
// ---------------------------------------------------------------------------

/** 节点/边的差异状态。单模型场景下后端统一给 `"same"`。 */
export type DiffStatus = "same" | "changed" | "added" | "removed";

/** 节点在图上的角色，前端据此决定展示与图标。 */
export type NodeKind =
  "operator" | "graph_input" | "graph_output" | "initializer";

/** 一个值的引用（节点详情里用）。 */
export interface ValueRef {
  description?: string;
  denotation?: string;
  quantization?: MetaPair[];
  /** 值 ID，同一张图内唯一，例如 `v12`。 */
  id: string;
  /** 原始名字；空串是合法的。 */
  name: string;
  /** 展示用类型，例如 `float32[1, 3, 224, 224]`；无类型信息时为 `?`。 */
  ty: string;
  /** 若这是 initializer，其元信息；否则为 `null`。 */
  initializer: TensorMetaView | null;
  /** 该值是否同时是图输入（IR≥4 里 initializer 也会出现在 input）。 */
  is_graph_input: boolean;
  /** 该值是否图输出。 */
  is_graph_output: boolean;
}

/** 张量元信息和限长预览。 */
export interface TensorMetaView {
  location?: [number, number, number] | null;
  category?: string;
  preview?: string[] | null;
  /** 元素类型名，例如 `float32`。 */
  data_type: string;
  /** 形状。 */
  dims: number[];
  /** 元素总数（Rust `u64`，超过 2^53 的极端模型会丢精度，仅作展示）。 */
  elements: number;
  /** 稀疏权重存储的值数；预览不会补齐为稠密数组。 */
  sparse_values?: number;
  /** 数据来源：`raw_data` / `typed_data` / `external` / `segmented` / `empty`。 */
  source: string;
  /** 数据字节数；`string` 等无法估算时后端给 `null`。 */
  byte_len: number | null;
  /** 外部数据文件名，仅 `source === "external"` 时有值。 */
  external_file: string | null;
}

/** 一条属性。 */
export interface AttrView {
  description?: string;
  tensors?: TensorMetaView[];
  /** 属性名。 */
  name: string;
  /** 展示用值，**后端已格式化**（例如 `[1, 3, 224, 224]`、`<3 tensors>`），前端不要再加工。 */
  value: string;
  /** 值的种类，用于上色/折叠：`float|int|string|tensor|subgraph|...`。 */
  kind: string;
}

/** 节点的完整详情（Inspector 面板用）。 */
export interface NodeDetail {
  schema_version?: number | null;
  input_names?: string[];
  output_names?: string[];
  /** 角色，与所属 `RenderNode.kind` 一致。 */
  kind: NodeKind;
  /** `domain::op_type` 形式的算子标识。 */
  op_id: string;
  /** 算子名。 */
  op_type: string;
  /** 算子域（空串已被后端归一化成 `ai.onnx`）。 */
  domain: string;
  /** 节点名，常为空串。 */
  name: string;
  /** `overload`（AI ONNX 1.17+）。 */
  overload: string;
  /** `doc_string`。 */
  doc_string: string;
  /** 输入槽位；`null` 表示该槽位为空。ONNX 用 `""` 表示可选输入缺省，后端已转成 `null`。 */
  inputs: (ValueRef | null)[];
  /** 输出值。 */
  outputs: ValueRef[];
  /** 全部属性，供节点详情展示，与 `RenderNode.args` 保持相同顺序。 */
  attributes: AttrView[];
  /** 带子图的属性数量（If/Loop/Scan/SequenceMap）。 */
  subgraph_count: number;
  /** `metadata_props`（1.18+）。 */
  metadata: MetaPair[];
  /** 推断出的输入 tensor 形状（来自 `value_info`），只有算子节点有。 */
  input_shapes: string[];
  /** 推断出的输出 tensor 形状。 */
  output_shapes: string[];
}

/** 一条 key-value 元信息。 */
export interface MetaPair {
  /** key。 */
  key: string;
  /** value。 */
  value: string;
}

/** 一个节点，前端直接画。 */
export type NodeSummary = Pick<NodeDetail, "name" | "op_type">;

export interface RenderNode<D = NodeSummary> {
  /**
   * 稳定 ID：`n{index}` 算子 / `in:{name}` 图输入 / `out:{name}` 图输出 /
   * `w:{name}` initializer（只在单侧 diff 或图输出时单独出现，其余 initializer
   * 是消费节点体内的 chip）。
   *
   * **diff 时两侧共享同一个 ID**，所以它可以当作跨模型的节点主键（React key、
   * 选中态、布局合并都基于它）。
   */
  id: string;
  /** 标题栏文字。 */
  label: string;
  /** Netron 配色分类，例如 `layer` / `activation` / `tensor`。 */
  category: string | null;
  /**
   * 节点体里显示的完整属性行，与 `detail.attributes` 的顺序和内容一致。
   * 元组是 `[名字, 展示值]`；是否渲染由设置控制。
   */
  args: [string, string][];
  /**
   * 该算子节点的常量输入 chip（weight / bias 之类），元组是 `[名字, 形状或数值]`。
   *
   * 与上面的 `args`（属性）相互独立：`args` 是算子属性，`chips` 是吃进来的常量。
   * 非标量张量的值形如 `〈3×3×1×1〉`（尖括号 + 乘号），标量常量是实际数值文本
   * （`"0.5"`、`"3"`）；渲染层据此决定是否画等号。
   */
  chips: [string, string][];
  /** 与 chips 对齐的权重差异状态；没有标出的 chip 无权重差异。 */
  weightStatus?: DiffStatus[];
  /** 差异高亮。 */
  status: DiffStatus;
  /** 角色。 */
  kind: NodeKind;
  /** 首屏只带搜索和剖析需要的节点标识。 */
  detail: D;
}

/**
 * 一条有向边。
 *
 * **刻意不带标签**：边上的值名又长又密，画出来会盖住节点和连线，而且
 * grapher 会把标签尺寸交给 dagre 预留空隙。值名去右侧详情面板看。
 */
export interface RenderEdge {
  /** 起点节点 ID（即 `RenderNode.id`）。 */
  from: string;
  /** 终点节点 ID。 */
  to: string;
  /** 差异高亮。 */
  status: DiffStatus;
}

/** 图输入 / 图输出面板的条目。 */
export interface GraphPort {
  /** 值 ID。 */
  id: string;
  /** 名字。 */
  name: string;
  /** 展示用类型。 */
  ty: string;
  /** 对应的伪节点 ID（点击时联动高亮）。 */
  node_id: string;
}

/** 图级别的统计。 */
export interface GraphStats {
  /** 实际画出的算子节点数（折叠掉的 Constant 不计）。 */
  nodes: number;
  /** 实际画出的伪节点数（图输入 + 图输出 + 单独显示的 initializer）。 */
  virtual_nodes: number;
  /** 边数。 */
  edges: number;
  /** initializer 总数（包含变成 chip 的）。 */
  initializers: number;
  /** 子图数（不递归展开）。 */
  subgraphs: number;
}

/** 模型元信息（文件级）。 */
export interface ModelMeta {
  /** 打开时的文件路径；内存加载时为 `null`。 */
  path: string | null;
  /** 文件名（不含目录）。 */
  file_name: string;
  /** 文件字节数。 */
  size: number;
  /** IR 版本。 */
  ir_version: number;
  /** `model_version`（标准字段）。 */
  model_version: number;
  /** `producer_name`。 */
  producer: string;
  /** `producer_version`。 */
  producer_version: string;
  /** `domain`。 */
  domain: string;
  /** `doc_string`。 */
  doc_string: string;
  /** `metadata_props`（标准字段）。 */
  metadata: MetaPair[];
  /** `opset_import` 列表。 */
  opsets: OpsetView[];
  /** 模型里 local function 的数量。 */
  function_count: number;
  /** 顶层图名字。 */
  graph_name: string;
}

/** 一个 opset 导入。 */
export interface OpsetView {
  /** 域（空串已被后端归一化成 `ai.onnx`）。 */
  domain: string;
  /** 展示用域名（默认域显示为 `ai.onnx`）。 */
  display_domain: string;
  /** 版本号。 */
  version: number;
}

/** 图本身的信息。 */
export interface GraphInfo {
  /** 图名。 */
  name: string;
  /** `doc_string`。 */
  doc_string: string;
  /** `metadata_props`。 */
  metadata: MetaPair[];
  /** 结构性问题数量，等于 `GraphView.issues.length`。 */
  issue_count: number;
}

/** 图里的一个结构性问题。 */
export interface IssueView {
  /** 问题种类：`unknown_input` / `duplicate_producer` / `unproduced_output` / `initializer_conflict`。 */
  kind: string;
  /** 人读的描述（后端已是中文）。 */
  message: string;
}

/** 一整张图的视图（单模型页）。 */
export interface GraphView<D = NodeSummary> {
  /** 模型元信息。 */
  meta: ModelMeta;
  /** 图元信息。 */
  graph: GraphInfo;
  /** 节点（含伪节点）。 */
  nodes: RenderNode<D>[];
  /** 边。 */
  edges: RenderEdge[];
  /** 图输入。 */
  inputs: GraphPort[];
  /** 图输出。 */
  outputs: GraphPort[];
  /** 结构性问题。 */
  issues: IssueView[];
  /** 统计。 */
  stats: GraphStats;
}

// ---------------------------------------------------------------------------
// diff（对应 dto.rs 下半部分）
// ---------------------------------------------------------------------------

/** 配对方式，即「为什么这两个节点被认为是同一个」。 */
export type MatchKind = "anchor" | "exact" | "named" | "local" | "op_type";

/** 一条属性变化。 */
export interface AttrChangeView {
  /** 属性名。 */
  name: string;
  /** 左侧值；`null` 表示左侧没有这个属性。 */
  left: string | null;
  /** 右侧值；`null` 表示右侧没有这个属性。 */
  right: string | null;
}

/** 一个输入槽位的变化。 */
export interface InputChangeView {
  /** 原始槽位号（从 0 开始）。 */
  slot: number;
  left: ValueSourceView | null;
  right: ValueSourceView | null;
}

export type ValueSourceView =
  | {
      kind: "graph_input" | "initializer" | "outer_scope" | "missing";
      name: string;
    }
  | {
      kind: "produced";
      name: string;
      node: string;
      output_slot: number | null;
    };

/** 一对配对节点的变化详情。 */
export interface NodeChangeView {
  /** 共享 ID（`n{left_index}`），与两侧 `RenderNode.id` 对齐。 */
  id: string;
  /** 配对方式。 */
  method: MatchKind;
  /** 左侧节点 ID。 */
  left: string;
  /** 右侧节点 ID。 */
  right: string;
  /** 算子名是否变了。 */
  op_type_changed: boolean;
  /** 左侧算子名。 */
  left_op: string;
  /** 右侧算子名。 */
  right_op: string;
  /** 输入槽位数量是否变了。 */
  input_count_changed: boolean;
  /** 输出数量是否变了。 */
  output_count_changed: boolean;
  /** 属性变化。 */
  attributes: AttrChangeView[];
  /** 输入来源变化。 */
  inputs: InputChangeView[];
}

/** 一个图输入/输出的变化。 */
export interface PortChangeView {
  /** 名字。 */
  name: string;
  /** 左侧类型；`null` 表示左侧没有。 */
  left: string | null;
  /** 右侧类型。 */
  right: string | null;
  source: {
    left: ValueSourceView | null;
    right: ValueSourceView | null;
  } | null;
}

/**
 * diff 的统计。
 *
 * 算子节点与伪节点（图输入 / 图输出 / initializer）分开计数：`Diff` 只比较
 * 算子，伪节点的增删是视图层补的，混进同一个数字会和图上着色对不上。
 */
export interface DiffSummary {
  /** 相同算子节点数。 */
  same: number;
  /** 结构变化的算子节点数。 */
  changed: number;
  /** 只在左侧的算子节点数。 */
  removed: number;
  /** 只在右侧的算子节点数。 */
  added: number;
  /** 只在左侧的伪节点数（图输入 / 图输出 / initializer）。 */
  removed_values: number;
  /** 只在右侧的伪节点数。 */
  added_values: number;
  /** 比较范围内没有检测到差异，也没有未验证的项目。 */
  empty: boolean;
  /** 两侧主图中会影响比较的结构问题总数。 */
  graph_issues: number;
  /** 图输入变化。 */
  inputs: PortChangeView[];
  /** 图输出变化。 */
  outputs: PortChangeView[];
  /** 左右模型元信息里值得提醒的差异（例如 opset 版本不同）。 */
  meta_notes: MetaNote[];
  uncompared: UncomparedView[];
}

export interface UncomparedView {
  kind:
    | "training_graphs"
    | "device_configurations"
    | "nested_weights"
    | "tensor_attribute_data"
    | "unknown_fields"
    | "invalid_definitions";
  left: number;
  right: number;
}

export interface MetaNote {
  kind: "ir_version" | "opset" | "model_version" | "metadata_props";
  name: string | null;
  left: string | null;
  right: string | null;
}

/** 双模型对比的完整视图。 */
export interface DiffView<D = NodeSummary> {
  /** 左侧图的视图（`nodes` 已带 diff 状态）。 */
  left: GraphView<D>;
  /** 右侧图的视图（`nodes` 已带 diff 状态）。 */
  right: GraphView<D>;
  /** 统计。 */
  summary: DiffSummary;
  /** 变化节点的详情，只含 `changed` 的配对；`same` 不进这里。 */
  changes: NodeChangeView[];
  /** 已从主图移除的独立权重卡片；保留有界的数值预览与消费算子。 */
  weights: WeightDiffView[];
  functions: FunctionDiffView[];
}

export interface FunctionDiffView {
  domain: string;
  name: string;
  overload: string;
  status: Exclude<DiffStatus, "same">;
}

export interface WeightTensorView {
  dataType: string;
  dims: number[];
  sparse: boolean;
  preview: string[] | null;
  hasMore: boolean;
}

export interface WeightConsumerView {
  node_id: string;
  op_type: string;
}

export interface WeightDiffView {
  id: string;
  name: string;
  status: Exclude<DiffStatus, "same">;
  verification: "verified" | "partial" | "unverified";
  sparse_changes: ("values" | "indices")[];
  unverified_sparse_parts: ("values" | "indices")[];
  left: WeightTensorView | null;
  right: WeightTensorView | null;
  consumers: WeightConsumerView[];
}

// ---------------------------------------------------------------------------
// Tauri 命令层（不属于 dto.rs）
// ---------------------------------------------------------------------------

/**
 * 编译期版本信息，来自 `client/src-tauri/src/commands/build_info.rs`。
 *
 * 这个结构体上有 `#[serde(rename_all = "camelCase")]`，所以它是本文件里
 * **唯一** camelCase 的 DTO —— 别按上面的 snake_case 规则改成
 * `package_version`，那样运行时拿到的是 `undefined`。
 */
export interface BuildInfo {
  /** Cargo 包版本。 */
  packageVersion: string;
  /** 展示用版本。 */
  displayVersion: string;
  /** 构建时的 git commit 短哈希。 */
  commitHash: string;
  /** 发布渠道。 */
  channel: string;
  /** 内嵌 ONNX descriptor 对应的 ONNX 规范版本。 */
  onnxVersion: string;
}

/** 应用内更新检查状态，对应 `client/src-tauri/src/commands/app_update.rs`。 */
export type AppUpdateStatus =
  "unsupported" | "throttled" | "upToDate" | "available" | "error";

export interface AppUpdateCheckResult {
  status: AppUpdateStatus;
  available: boolean;
  currentVersion: string;
  version: string | null;
  body: string | null;
  date: string | null;
  reason: string | null;
}

export type AppUpdateEventPayload =
  | { event: "started"; data: { contentLength: number | null } }
  | { event: "progress"; data: { chunkLength: number } }
  | { event: "finished"; data: Record<string, never> };
