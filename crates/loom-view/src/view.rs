//! 视图构建：把 [`Graph`] / [`Diff`] 摊平成前端 DTO。
//!
//! # 这里做的事
//!
//! 1. 把规范化图（整数 ID、枚举值）翻译成前端能直接画的 `GraphView`；
//! 2. 把 diff 的配对结果**注入**两张 `GraphView` 的 `status` 字段；
//! 3. 给配对节点分配**共享 ID**，让前端的 `layoutUnion()` 能把两侧当成同一节点。
//!
//! # 伪节点
//!
//! 图输入、图输出在 proto 里不是节点，但画到图上需要"有头有尾"，所以生成
//! 两类伪节点：
//!
//! | 前缀 | 含义 |
//! |---|---|
//! | `in:{name}` | 图输入 |
//! | `out:{name}` | 图输出 |
//!
//! initializer 不单独画节点：它挂在消费算子的输入槽位上，变成节点体内的一行
//! chip（`RenderNode.chips`，形状 `〈3×3×1×1〉` 或标量数值），与 Netron 一致。
//! 对比页也不再把差异 initializer 画成 `w:{name}` 伪节点：主图只呈现计算拓扑；
//! 参数差异在 `DiffView.weights` 中独立列出，算子 chip 标出变化状态。
//! 若 initializer 同时是图输出，仍保留单独的 `w:` 节点以表达产出。
//!
//! 可折叠的 `Constant` 与 initializer 同等对待：节点本身不画，输出值变成消费者
//! 的常量输入 chip。折叠条件照抄 Netron（`onnx.js` 的 `Context.Graph.push`）：
//! `Constant`、单属性 `value`/`sparse_value` 张量、无输入、单输出、输出不是
//! 图输入/图输出且只被一个节点消费；并且只在 diff 状态为 `same` 时折叠
//! （被改动/新增/删除的 `Constant` 必须看得见）。
//!
//! **IR ≥ 4 的 initializer 也会出现在 `graph.input` 里**，这种值不算图输入，
//! [`GraphPort`] 也因此只收非 initializer 的图输入。
//!
//! # diff 模式下的节点 ID
//!
//! 单模型：算子 `n{index}`。
//!
//! 对比模式为了让两侧共享 ID：
//!
//! - 配上的节点 → `n{左侧 index}`（两侧相同）；
//! - 只在左侧 → `n{左侧 index}`；
//! - 只在右侧 → `a{右侧 index}`。
//!
//! 用 `a` 前缀是为了避开"右侧 index 恰好等于某个左侧 index"的撞车。

mod coverage;
mod functions;
mod preview;
mod weights;

use std::collections::{HashMap, HashSet};

use loom_diff::signature::{classify, ValueKind};
use loom_diff::{Diff, MatchMethod, NodeStatus, Side};
use loom_ir::{Attribute, AttributeValue, Graph, GraphIssue, Node, NodeId, Value, ValueId};
use loom_onnx::fields::{list, message, messages, stored};
use loom_onnx::opset_meta::OpsetSet;
use loom_onnx::tensor::{scalar_text, DataSource, TensorMeta};
use loom_onnx::Model;
use prost_reflect::DynamicMessage;

use crate::category::category_for;
use crate::dto::{
    AttrChangeView, AttrView, DiffStatus, DiffSummary, DiffView, GraphInfo, GraphPort, GraphStats,
    GraphView, InputChangeView, IssueView, MatchKind, MetaNote, MetaNoteKind, MetaPair, ModelMeta,
    NodeChangeView, NodeDetail, NodeKind, NodeLocation, NodeSummary, OpsetView, PortChangeView,
    PortSourceChangeView, RenderEdge, RenderNode, TensorMetaView, ValueRef, ValueSourceView,
    WeightDiffView, WeightVerification,
};
use crate::op_inputs::input_slot;
use crate::Result;
use weights::{tensors, weight_changes, Initializer, Initializers, Tensors, WeightSide};

/// 构建单模型视图。
pub fn build_graph_view(model: &Model, graph: &Graph) -> Result<GraphView> {
    graph_view(model, graph)
}

/// The desktop canvas doesn't need ports, attributes and tensor previews for every card.
pub fn build_graph_summary(model: &Model, graph: &Graph) -> Result<GraphView<NodeSummary>> {
    graph_view(model, graph)
}

fn graph_view<D: DetailPayload>(model: &Model, graph: &Graph) -> Result<GraphView<D>> {
    let identity = Identity::single(graph);
    Ok(build_side(model, graph, &identity, &tensors(model), None))
}

/// 构建双模型对比视图。
pub fn build_diff_view(
    left_model: &Model,
    left_graph: &Graph,
    right_model: &Model,
    right_graph: &Graph,
    diff: &Diff,
) -> Result<DiffView> {
    diff_view(left_model, left_graph, right_model, right_graph, diff)
}

pub fn build_diff_summary(
    left_model: &Model,
    left_graph: &Graph,
    right_model: &Model,
    right_graph: &Graph,
    diff: &Diff,
) -> Result<DiffView<NodeSummary>> {
    diff_view(left_model, left_graph, right_model, right_graph, diff)
}

fn diff_view<D: DetailPayload>(
    left_model: &Model,
    left_graph: &Graph,
    right_model: &Model,
    right_graph: &Graph,
    diff: &Diff,
) -> Result<DiffView<D>> {
    let mut left_only_names: HashSet<String> = HashSet::new();
    let mut right_only_names: HashSet<String> = HashSet::new();
    for change in diff.inputs.iter().chain(diff.outputs.iter()) {
        match (change.left, change.right) {
            (Some(_), None) => {
                left_only_names.insert(change.name.clone());
            }
            (None, Some(_)) => {
                right_only_names.insert(change.name.clone());
            }
            _ => {}
        }
    }
    // initializer 不在 diff 的结构比较范围内，这里按名字补一遍，
    // 否则"删掉一个权重"在图上完全看不出来。
    let initializer_names = |graph: &Graph| {
        graph
            .values
            .iter()
            .filter(|v| v.is_initializer())
            .map(Value::display_name)
            .collect::<HashSet<_>>()
    };
    let left_initializers = initializer_names(left_graph);
    let right_initializers = initializer_names(right_graph);
    left_only_names.extend(left_initializers.difference(&right_initializers).cloned());
    right_only_names.extend(right_initializers.difference(&left_initializers).cloned());

    let left_identity = Identity::for_side(left_graph, diff, Side::Left, left_only_names);
    let right_identity = Identity::for_side(right_graph, diff, Side::Right, right_only_names);
    let left_tensors = tensors(left_model);
    let right_tensors = tensors(right_model);
    let weights = weight_changes(
        WeightSide {
            model: left_model,
            graph: left_graph,
            tensors: &left_tensors,
            identity: &left_identity,
        },
        WeightSide {
            model: right_model,
            graph: right_graph,
            tensors: &right_tensors,
            identity: &right_identity,
        },
    );
    // 只有已确认的权重变化才在图上高亮。
    let weight_status = weights
        .iter()
        .filter(|w| w.verification != WeightVerification::Unverified)
        .map(|w| (w.name.as_str(), w.status))
        .collect();
    let mut left = build_side(
        left_model,
        left_graph,
        &left_identity,
        &left_tensors,
        Some(&weight_status),
    );
    let mut right = build_side(
        right_model,
        right_graph,
        &right_identity,
        &right_tensors,
        Some(&weight_status),
    );
    mark_edges(&mut left.edges, &right.edges, DiffStatus::Removed);
    mark_edges(&mut right.edges, &left.edges, DiffStatus::Added);

    let counts = diff.counts();
    let removed_values = count_values(&left, left_graph, &weights, DiffStatus::Removed);
    let added_values = count_values(&right, right_graph, &weights, DiffStatus::Added);
    let input_changes = port_changes(left_graph, right_graph, &diff.inputs);
    let output_changes = port_changes(left_graph, right_graph, &diff.outputs);
    let meta_notes = meta_notes(left_model, right_model);
    let (functions, invalid_functions) = functions::compare(left_model, right_model);
    let uncompared = coverage::compare(left_model, right_model, invalid_functions);
    let graph_issues = left.issues.len() + right.issues.len();
    let empty = counts.changed == 0
        && counts.removed == 0
        && counts.added == 0
        && removed_values == 0
        && added_values == 0
        && input_changes.is_empty()
        && output_changes.is_empty()
        && weights.is_empty()
        && meta_notes.is_empty()
        && functions.is_empty()
        && uncompared.is_empty()
        && graph_issues == 0;
    let summary = DiffSummary {
        // 折叠掉的 Constant 不画在图上，摘要里的 same 也跟着按图上实际可见的
        // same 算子数算，否则摘要与着色会对不上。
        same: count_operators(&left, DiffStatus::Same),
        changed: counts.changed,
        removed: counts.removed,
        added: counts.added,
        removed_values,
        added_values,
        empty,
        graph_issues,
        inputs: input_changes,
        outputs: output_changes,
        meta_notes,
        uncompared,
    };

    let changes = node_changes(left_graph, right_graph, diff);

    Ok(DiffView {
        left,
        right,
        summary,
        changes,
        weights,
        functions,
    })
}

fn node_changes(left_graph: &Graph, right_graph: &Graph, diff: &Diff) -> Vec<NodeChangeView> {
    fn node_label(node: &Node) -> String {
        let op = node.op_id();
        if node.overload.is_empty() {
            op
        } else {
            format!("{op} ({})", node.overload)
        }
    }
    diff.pairs
        .iter()
        .filter_map(|pair| match &pair.status {
            NodeStatus::Changed(change) => {
                let left_node = left_graph.node(pair.left)?;
                let right_node = right_graph.node(pair.right)?;
                Some(NodeChangeView {
                    id: pair.left.to_string(),
                    method: match_kind(pair.method),
                    left: pair.left.to_string(),
                    right: pair.right.to_string(),
                    op_type_changed: change.op_type,
                    left_op: node_label(left_node),
                    right_op: node_label(right_node),
                    input_count_changed: change.input_count,
                    output_count_changed: change.output_count,
                    attributes: change
                        .attributes
                        .iter()
                        .map(|attribute| AttrChangeView {
                            name: attribute.name.clone(),
                            left: attribute.left.clone(),
                            right: attribute.right.clone(),
                        })
                        .collect(),
                    inputs: change
                        .inputs
                        .iter()
                        .map(|input| InputChangeView {
                            slot: input.slot,
                            left: source_view(left_graph, input.left),
                            right: source_view(right_graph, input.right),
                        })
                        .collect(),
                })
            }
            _ => None,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// 节点 ID 分配
// ---------------------------------------------------------------------------

/// 一个节点在 `GraphView.nodes` 里的 id 与差异状态。
#[derive(Debug, Clone)]
struct NodeEntry {
    id: String,
    status: DiffStatus,
    rewired_inputs: Vec<u32>,
}

/// 节点 → 视图 id / 状态的映射。
#[derive(Debug, Clone)]
struct Identity {
    nodes: HashMap<NodeId, NodeEntry>,
    only_here: HashSet<String>,
    unmatched: DiffStatus,
    rewired_outputs: HashSet<ValueId>,
}

impl Identity {
    fn single(graph: &Graph) -> Self {
        let nodes = graph
            .nodes
            .iter()
            .map(|node| {
                (
                    node.id,
                    NodeEntry {
                        id: node.id.to_string(),
                        status: DiffStatus::Same,
                        rewired_inputs: Vec::new(),
                    },
                )
            })
            .collect();
        Self {
            nodes,
            only_here: HashSet::new(),
            unmatched: DiffStatus::Same,
            rewired_outputs: HashSet::new(),
        }
    }

    fn for_side(graph: &Graph, diff: &Diff, side: Side, only_here: HashSet<String>) -> Self {
        let (index, unmatched) = match side {
            Side::Left => (&diff.left_index, DiffStatus::Removed),
            Side::Right => (&diff.right_index, DiffStatus::Added),
        };
        let nodes = graph
            .nodes
            .iter()
            .map(|node| {
                let entry = match index.get(&node.id) {
                    Some(&i) => {
                        let pair = &diff.pairs[i];
                        NodeEntry {
                            id: pair.left.to_string(),
                            status: status_of(&pair.status),
                            rewired_inputs: match &pair.status {
                                NodeStatus::Changed(change) => {
                                    change.inputs.iter().map(|input| input.slot).collect()
                                }
                                _ => Vec::new(),
                            },
                        }
                    }
                    None => NodeEntry {
                        id: match side {
                            Side::Left => node.id.to_string(),
                            Side::Right => format!("a{}", node.id.0),
                        },
                        status: unmatched,
                        rewired_inputs: Vec::new(),
                    },
                };
                (node.id, entry)
            })
            .collect();
        Self {
            nodes,
            only_here,
            unmatched,
            rewired_outputs: diff
                .outputs
                .iter()
                .filter(|change| change.source_changed)
                .filter_map(|change| match side {
                    Side::Left => change.left,
                    Side::Right => change.right,
                })
                .collect(),
        }
    }

    fn node(&self, id: NodeId) -> &NodeEntry {
        // 节点一定在表里；缺失时给个不会 panic 的兜底。
        static FALLBACK: NodeEntry = NodeEntry {
            id: String::new(),
            status: DiffStatus::Same,
            rewired_inputs: Vec::new(),
        };
        self.nodes.get(&id).unwrap_or(&FALLBACK)
    }

    /// 伪节点（图输入/输出/initializer）的差异状态。
    fn value_status(&self, name: &str) -> DiffStatus {
        if self.only_here.contains(name) {
            self.unmatched
        } else {
            DiffStatus::Same
        }
    }
}

fn status_of(status: &NodeStatus) -> DiffStatus {
    match status {
        NodeStatus::Same => DiffStatus::Same,
        NodeStatus::Changed(_) => DiffStatus::Changed,
        NodeStatus::Removed => DiffStatus::Removed,
        NodeStatus::Added => DiffStatus::Added,
    }
}

fn match_kind(method: MatchMethod) -> MatchKind {
    match method {
        MatchMethod::Anchor => MatchKind::Anchor,
        MatchMethod::Exact => MatchKind::Exact,
        MatchMethod::Named => MatchKind::Named,
        MatchMethod::Local => MatchKind::Local,
        MatchMethod::OpType => MatchKind::OpType,
    }
}

// ---------------------------------------------------------------------------
// 布局：折叠与 chip
// ---------------------------------------------------------------------------

/// 同一份权重索引用于对比和绘制，单模型不输出差异状态。
struct Layout<'a> {
    opsets: OpsetSet,
    folded: HashMap<ValueId, String>,
    folded_nodes: HashSet<NodeId>,
    tensors: &'a Initializers<'a>,
    weights: Option<&'a HashMap<&'a str, DiffStatus>>,
}

/// 可折叠的 `Constant` 节点，条件与 Netron `Context.Graph.push` 一致。
///
/// 只折叠 diff 状态为 `same` 的节点 —— 被改动、新增、删除的 `Constant` 必须
/// 留在图上让用户看见。返回 输出值 ID → chip 文本。
fn foldable_constants(
    graph: &Graph,
    identity: &Identity,
    proto_graph: Option<&DynamicMessage>,
) -> (HashMap<ValueId, String>, HashSet<NodeId>) {
    // 统计每个值被节点输入/输出引用的次数；图输入与图输出名先扣掉，
    // 这样"恰被一个节点消费"同时排除了被图输入/图输出占用的情况。
    let mut input_uses: HashMap<&str, usize> = HashMap::new();
    let mut output_uses: HashMap<&str, usize> = HashMap::new();
    for node in &graph.nodes {
        for (_, value_id) in node.real_inputs() {
            if let Some(value) = graph.value(value_id) {
                *input_uses.entry(value.name.as_str()).or_insert(0) += 1;
            }
        }
        for value_id in &node.outputs {
            if let Some(value) = graph.value(*value_id) {
                *output_uses.entry(value.name.as_str()).or_insert(0) += 1;
            }
        }
    }
    for value in graph.graph_inputs() {
        input_uses.remove(value.name.as_str());
    }
    for value in graph.graph_outputs() {
        output_uses.remove(value.name.as_str());
    }

    let mut folded = HashMap::new();
    let mut folded_nodes = HashSet::new();
    for node in &graph.nodes {
        if node.op_type != "Constant"
            || node.domain != loom_onnx::opset_meta::DEFAULT_DOMAIN_CANONICAL
        {
            continue;
        }
        if identity.node(node.id).status != DiffStatus::Same {
            continue;
        }
        if node.inputs.iter().any(Option::is_some) || node.outputs.len() != 1 {
            continue;
        }
        if node.attributes.len() != 1 || !is_constant_tensor_attribute(&node.attributes[0]) {
            continue;
        }
        let Some(output) = graph.value(node.outputs[0]) else {
            continue;
        };
        if output.is_graph_input() || output.is_graph_output() {
            continue;
        }
        if input_uses.get(output.name.as_str()).copied() != Some(1) {
            continue;
        }
        if output_uses.get(output.name.as_str()).copied() != Some(1) {
            continue;
        }
        let text = constant_chip_content(node, proto_graph);
        folded.insert(output.id, text);
        folded_nodes.insert(node.id);
    }
    (folded, folded_nodes)
}

/// `Constant` 的唯一属性是否是 Netron 会折叠的张量常量（`value` → Tensor，
/// `sparse_value` → SparseTensor）。
fn is_constant_tensor_attribute(attribute: &Attribute) -> bool {
    matches!(
        (attribute.name.as_str(), &attribute.value),
        ("value", AttributeValue::Tensor(_)) | ("sparse_value", AttributeValue::SparseTensor(_))
    )
}

/// 折叠后的 `Constant` 在消费者体内的文本：非标量画形状，标量从原始 proto
/// 解码数值。
fn constant_chip_content(node: &Node, proto_graph: Option<&DynamicMessage>) -> String {
    let attribute = node.attributes.first();
    let dims = attribute.and_then(|attribute| match &attribute.value {
        AttributeValue::Tensor(tensor) | AttributeValue::SparseTensor(tensor) => {
            Some(tensor.dims.clone())
        }
        _ => None,
    });
    match dims {
        Some(dims) if !dims.is_empty() => format!("〈{}〉", chip_dims(&dims)),
        _ => scalar_chip_text(constant_scalar(proto_graph, node)),
    }
}

/// 折叠掉的 `Constant` 的标量数值：从 proto 里 `node[index]` 的
/// `attribute[0].t`（或 `sparse_value.sparse_tensor.values`）解码。
fn constant_scalar(proto_graph: Option<&DynamicMessage>, node: &Node) -> Option<String> {
    scalar_text(constant_tensor(proto_graph, node)?)
}

fn constant_tensor<'a>(
    proto_graph: Option<&'a DynamicMessage>,
    node: &Node,
) -> Option<&'a DynamicMessage> {
    let proto_node = list(proto_graph?, "node")
        .get(node.index as usize)?
        .as_message()?;
    let attribute = list(proto_node, "attribute").first()?.as_message()?;
    let tensor = if node.attributes.first()?.name == "sparse_value" {
        message(message(attribute, "sparse_tensor")?, "values")?
    } else {
        message(attribute, "t")?
    };
    Some(tensor)
}

#[derive(Default)]
struct Chips {
    rows: Vec<(String, String)>,
    statuses: Vec<DiffStatus>,
}

/// 同一遍按槽位生成文本和状态，保证两者下标一致。变长槽位占用剩余输入。
fn node_chips(graph: &Graph, node: &Node, layout: &Layout) -> Chips {
    let opset = layout.opsets.version(&node.domain);
    let mut chips = Chips::default();
    let mut start = 0;
    while start < node.inputs.len() {
        let slot = input_slot(&node.domain, &node.op_type, opset, start);
        let end = if slot.is_some_and(|s| s.is_list()) {
            node.inputs.len()
        } else {
            start + 1
        };
        let inputs = node.inputs[start..end]
            .iter()
            .flatten()
            .filter_map(|id| graph.value(*id));
        start = end;

        let mut present = 0;
        let mut constant = None;
        let mut status = DiffStatus::Same;
        for value in inputs {
            present += 1;
            if value.initializer.is_some() {
                if layout.weights.is_none() && value.is_graph_output() {
                    continue;
                }
                if status == DiffStatus::Same {
                    if let Some(weights) = layout.weights {
                        status = weights
                            .get(value.name.as_str())
                            .copied()
                            .unwrap_or(DiffStatus::Same);
                    }
                }
            } else if !layout.folded.contains_key(&value.id) {
                continue;
            }
            constant = Some(value);
        }
        let Some(value) = constant else { continue };
        if present == 1 {
            let name = slot.map_or_else(|| value.display_name(), |s| s.name.clone());
            let text = match &value.initializer {
                Some(meta) => tensor_chip_text(meta, || {
                    scalar_text(layout.tensors.get(value.name.as_str())?.values()?)
                }),
                None => layout.folded[&value.id].clone(),
            };
            chips.rows.push((name, text));
        } else {
            chips.rows.push(("〈…〉".to_owned(), String::new()));
        }
        if layout.weights.is_some() {
            chips.statuses.push(status);
        }
    }
    chips
}

/// 非标量画形状 `〈d1×d2〉`；标量取解码出的数值文本（过长截断加 `…`）。
fn tensor_chip_text(meta: &TensorMeta, scalar: impl FnOnce() -> Option<String>) -> String {
    if meta.dims.is_empty() {
        scalar_chip_text(scalar())
    } else {
        format!("〈{}〉", chip_dims(&meta.dims))
    }
}

fn scalar_chip_text(scalar: Option<String>) -> String {
    match scalar {
        Some(text) if text.chars().count() > 10 => {
            let mut short: String = text.chars().take(10).collect();
            short.push('…');
            short
        }
        Some(text) => text,
        None => "〈…〉".to_owned(),
    }
}

/// `〈3×3×1×1〉` 的中间部分；动态维（负/符号维）写 `?`。
fn chip_dims(dims: &[i64]) -> String {
    let parts: Vec<String> = dims
        .iter()
        .map(|dim| {
            if *dim < 0 {
                "?".to_owned()
            } else {
                dim.to_string()
            }
        })
        .collect();
    parts.join("\u{00D7}")
}

fn build_side<D: DetailPayload>(
    model: &Model,
    graph: &Graph,
    identity: &Identity,
    tensors: &Initializers<'_>,
    weights: Option<&HashMap<&str, DiffStatus>>,
) -> GraphView<D> {
    let (folded, folded_nodes) = foldable_constants(graph, identity, model.graph().ok());
    let details = D::FULL.then(|| DetailIndex::new(model));
    let details = details.as_ref();
    let layout = Layout {
        opsets: model.opsets(),
        folded,
        folded_nodes,
        tensors,
        weights,
    };
    let mut nodes: Vec<RenderNode<D>> = Vec::with_capacity(graph.nodes.len());

    // 保持输入、直接输出的权重、图输出、算子的显示顺序。
    let mut inputs = Vec::new();
    let mut outputs = Vec::new();
    for value in graph
        .graph_inputs()
        .into_iter()
        .filter(|v| !v.is_initializer())
    {
        let node = value_node(value, NodeKind::GraphInput, identity, graph, details);
        inputs.push(graph_port(value, &node));
        nodes.push(node);
    }
    for value in graph
        .values
        .iter()
        .filter(|v| v.is_initializer() && v.is_graph_output())
    {
        nodes.push(value_node(
            value,
            NodeKind::Initializer,
            identity,
            graph,
            details,
        ));
    }
    for value in graph.graph_outputs() {
        let node = value_node(value, NodeKind::GraphOutput, identity, graph, details);
        outputs.push(graph_port(value, &node));
        nodes.push(node);
    }
    let virtual_nodes = nodes.len();

    // ---- 算子节点 ----
    for node in &graph.nodes {
        if layout.folded_nodes.contains(&node.id) {
            continue;
        }
        let entry = identity.node(node.id);
        nodes.push(operator_node(graph, node, entry, &layout, details));
    }

    let edges = build_edges(graph, identity, &layout);
    let edge_count = edges.len();

    let issues: Vec<IssueView> = graph.issues.iter().map(issue_view).collect();
    let initializer_count = graph
        .values
        .iter()
        .filter(|value| value.is_initializer())
        .count();
    // 统计口径跟着实际画出来的节点走，避免摘要/统计与图上不一致。
    let operator_nodes = nodes.len() - virtual_nodes;
    GraphView {
        meta: model_meta(model, graph),
        graph: GraphInfo {
            name: graph.name.clone(),
            doc_string: graph.doc_string.clone(),
            metadata: meta_pairs(&graph.metadata),
            issue_count: issues.len(),
        },
        nodes,
        edges,
        inputs,
        outputs,
        issues,
        stats: GraphStats {
            nodes: operator_nodes,
            virtual_nodes,
            edges: edge_count,
            initializers: initializer_count,
            subgraphs: graph.subgraphs.len(),
        },
    }
}

// 两侧都有的画面连线只要承载了一个变化槽位，就在两侧标记为变化。
fn mark_edges(edges: &mut [RenderEdge], other: &[RenderEdge], status: DiffStatus) {
    let shared: HashMap<_, _> = other
        .iter()
        .map(|edge| ((&edge.from, &edge.to), edge.status))
        .collect();
    for edge in edges {
        match shared.get(&(&edge.from, &edge.to)) {
            None => edge.status = status,
            Some(DiffStatus::Changed) => edge.status = DiffStatus::Changed,
            _ => {}
        }
    }
}

fn build_edges(graph: &Graph, identity: &Identity, layout: &Layout) -> Vec<RenderEdge> {
    let mut edges: Vec<RenderEdge> = Vec::new();
    // 去重键就是 (from, to)：边不带标签，同一对节点之间的多条连线在
    // grapher 里本来也会被 `setEdge()` 合并成一条（它按 `v:w` 作键）。
    let mut seen: HashMap<(String, String), usize> = HashMap::new();

    let source_of = |value: &Value| -> Option<String> {
        if let Some(producer) = value.producer {
            // 折叠掉的 Constant 不画节点，它的输出作为 chip 挂在消费者身上。
            if layout.folded.contains_key(&value.id) {
                return None;
            }
            return Some(identity.node(producer).id.clone());
        }
        if value.is_initializer() {
            if !value.is_graph_output() {
                return None;
            }
            return Some(format!("w:{}", value.display_name()));
        }
        if value.is_graph_input() {
            return Some(format!("in:{}", value.display_name()));
        }
        // 子图里引用外层作用域的值：本图没有对应节点，不画线。
        None
    };

    // 节点输入边：按节点顺序 + 槽位顺序产出，保证确定性。
    for node in &graph.nodes {
        if layout.folded_nodes.contains(&node.id) {
            continue;
        }
        let entry = identity.node(node.id);
        let target = &entry.id;
        if target.is_empty() {
            continue;
        }
        for (slot, value_id) in node.real_inputs() {
            let Some(value) = graph.value(value_id) else {
                continue;
            };
            let Some(from) = source_of(value) else {
                continue;
            };
            push_edge(
                &mut edges,
                &mut seen,
                from,
                target.clone(),
                entry.rewired_inputs.binary_search(&slot).is_ok(),
            );
        }
    }

    // 图输出边：生产者的输出值 → `out:` 伪节点。
    for value in graph.graph_outputs() {
        let Some(from) = source_of(value) else {
            continue;
        };
        push_edge(
            &mut edges,
            &mut seen,
            from,
            format!("out:{}", value.display_name()),
            identity.rewired_outputs.contains(&value.id),
        );
    }

    edges
}

fn push_edge(
    edges: &mut Vec<RenderEdge>,
    seen: &mut HashMap<(String, String), usize>,
    from: String,
    to: String,
    rewired: bool,
) {
    let index = seen.entry((from.clone(), to.clone())).or_insert_with(|| {
        let index = edges.len();
        edges.push(RenderEdge {
            from,
            to,
            status: DiffStatus::Same,
        });
        index
    });
    if rewired {
        edges[*index].status = DiffStatus::Changed;
    }
}

// ---------------------------------------------------------------------------
// 节点
// ---------------------------------------------------------------------------

pub struct DetailIndex<'a> {
    proto: Option<&'a DynamicMessage>,
    info: Tensors<'a>,
    annotations: Tensors<'a>,
    opsets: OpsetSet,
    tensors: Initializers<'a>,
}

impl<'a> DetailIndex<'a> {
    pub fn new(model: &'a Model) -> Self {
        let proto = model.graph().ok();
        let index = |fields: &[&'static str], key: &str| {
            let mut map = HashMap::new();
            if let Some(g) = proto {
                for field in fields {
                    for entry in messages(g, field) {
                        if let Some(name) = stored(entry, key).and_then(|v| v.as_str()) {
                            map.insert(name, entry);
                        }
                    }
                }
            }
            map
        };
        Self {
            proto,
            info: index(&["initializer", "value_info", "input", "output"], "name"),
            annotations: index(&["quantization_annotation"], "tensor_name"),
            opsets: model.opsets(),
            tensors: tensors(model),
        }
    }

    pub fn detail(&self, graph: &Graph, location: NodeLocation) -> Option<NodeDetail> {
        match location {
            NodeLocation::Operator(id) => {
                let node = graph.node(id)?;
                let schema = crate::op_inputs::signature(
                    &node.domain,
                    &node.op_type,
                    self.opsets.version(&node.domain),
                );
                let args = operator_args(node, schema);
                Some(operator_detail(graph, node, schema, &args, self))
            }
            NodeLocation::Value(id, kind) => {
                Some(value_detail(graph.value(id)?, kind, graph, self))
            }
        }
    }
}

type Schema = Option<&'static crate::op_inputs::Signature>;

trait DetailPayload {
    const FULL: bool;
    fn operator(
        graph: &Graph,
        node: &Node,
        schema: Schema,
        args: &[AttributeRow],
        index: Option<&DetailIndex<'_>>,
    ) -> Self;
    fn value(value: &Value, kind: NodeKind, graph: &Graph, index: Option<&DetailIndex<'_>>)
        -> Self;
}

impl DetailPayload for NodeSummary {
    const FULL: bool = false;
    fn operator(
        _: &Graph,
        node: &Node,
        _: Schema,
        _: &[AttributeRow],
        _: Option<&DetailIndex<'_>>,
    ) -> Self {
        Self {
            name: node.name.clone(),
            op_type: node.op_type.clone(),
            location: NodeLocation::Operator(node.id),
        }
    }
    fn value(value: &Value, kind: NodeKind, _: &Graph, _: Option<&DetailIndex<'_>>) -> Self {
        Self {
            name: value.display_name(),
            op_type: value_role(kind).1.to_owned(),
            location: NodeLocation::Value(value.id, kind),
        }
    }
}

impl DetailPayload for NodeDetail {
    const FULL: bool = true;
    fn operator(
        graph: &Graph,
        node: &Node,
        schema: Schema,
        args: &[AttributeRow],
        index: Option<&DetailIndex<'_>>,
    ) -> Self {
        operator_detail(graph, node, schema, args, index.expect("full detail index"))
    }
    fn value(
        value: &Value,
        kind: NodeKind,
        graph: &Graph,
        index: Option<&DetailIndex<'_>>,
    ) -> Self {
        value_detail(value, kind, graph, index.expect("full detail index"))
    }
}

type AttributeRow = (usize, (String, String));

fn operator_args(node: &Node, schema: Schema) -> Vec<AttributeRow> {
    let mut args: Vec<_> = node
        .attributes
        .iter()
        .enumerate()
        .map(|(i, attr)| {
            let data_type = schema.is_some_and(|s| s.data_types.contains(&attr.name));
            (
                i,
                (
                    attr.name.clone(),
                    attribute_display_value(&attr.value, data_type),
                ),
            )
        })
        .collect();
    args.sort_by(|(_, (a, _)), (_, (b, _))| a.cmp(b));
    args
}

fn operator_node<D: DetailPayload>(
    graph: &Graph,
    node: &Node,
    entry: &NodeEntry,
    layout: &Layout,
    index: Option<&DetailIndex<'_>>,
) -> RenderNode<D> {
    let chips = node_chips(graph, node, layout);
    let schema = crate::op_inputs::signature(
        &node.domain,
        &node.op_type,
        layout.opsets.version(&node.domain),
    );
    let args = operator_args(node, schema);
    let detail = D::operator(graph, node, schema, &args, index);
    RenderNode {
        id: entry.id.clone(),
        label: node.op_type.clone(),
        category: category_for(&node.op_type).map(|name| name.to_ascii_lowercase()),
        chips: chips.rows,
        weight_status: chips.statuses,
        args: args.into_iter().map(|(_, arg)| arg).collect(),
        status: entry.status,
        kind: NodeKind::Operator,
        detail,
    }
}

fn operator_detail(
    graph: &Graph,
    node: &Node,
    schema: Schema,
    args: &[AttributeRow],
    index: &DetailIndex<'_>,
) -> NodeDetail {
    let names = |slots: &[crate::op_inputs::Slot], count: usize| {
        (0..count)
            .map(|i| {
                crate::op_inputs::slot(slots, i)
                    .map_or_else(|| i.to_string(), |slot| slot.name.clone())
            })
            .collect::<Vec<_>>()
    };
    let mut input_names = names(
        schema.map_or(&[], |s| s.inputs.as_slice()),
        node.inputs.len(),
    );
    if schema.is_none() {
        if let Some((_, text)) = node.metadata.iter().find(|(key, _)| key == "input_names") {
            if let Some(items) = text.strip_prefix("['").and_then(|s| s.strip_suffix("']")) {
                for (name, item) in input_names.iter_mut().zip(items.split("', '")) {
                    *name = item.to_owned();
                }
            }
        }
    }
    let proto = index.proto;
    let attributes = proto
        .and_then(|g| list(g, "node").get(node.index as usize))
        .and_then(|n| n.as_message())
        .map(|n| list(n, "attribute"))
        .unwrap_or_default();
    // Display order is alphabetical; each view keeps its original index for
    // on-demand tensor reads. Share the same value formatter with detail views.
    let attributes = args
        .iter()
        .map(|(i, (_, value))| {
            let attribute = &node.attributes[*i];
            attr_view(
                node.index as usize,
                *i,
                attribute,
                attributes.get(*i).and_then(|a| a.as_message()),
                schema.is_some_and(|s| s.data_types.contains(&attribute.name)),
                value.clone(),
            )
        })
        .collect();
    NodeDetail {
        kind: NodeKind::Operator,
        schema_version: schema.map(|s| s.version),
        input_names,
        output_names: names(
            schema.map_or(&[], |s| s.outputs.as_slice()),
            node.outputs.len(),
        ),
        op_id: node.op_id(),
        op_type: node.op_type.clone(),
        domain: node.domain.clone(),
        name: node.name.clone(),
        overload: node.overload.clone(),
        doc_string: node.doc_string.clone(),
        inputs: node
            .inputs
            .iter()
            .map(|value| {
                value
                    .and_then(|id| graph.value(id))
                    .map(|value| value_ref(value, graph, index))
            })
            .collect(),
        outputs: node
            .outputs
            .iter()
            .filter_map(|id| graph.value(*id))
            .map(|value| value_ref(value, graph, index))
            .collect(),
        attributes,
        subgraph_count: node.subgraph_attrs.len(),
        metadata: meta_pairs(&node.metadata),
        input_shapes: Vec::new(),
        output_shapes: Vec::new(),
    }
}

fn graph_port(value: &Value, node: &RenderNode<impl Sized>) -> GraphPort {
    GraphPort {
        id: value.id.to_string(),
        name: node.label.clone(),
        ty: value.ty.display(),
        node_id: node.id.clone(),
    }
}

fn value_role(kind: NodeKind) -> (&'static str, &'static str) {
    match kind {
        NodeKind::GraphInput => ("in", "Input"),
        NodeKind::GraphOutput => ("out", "Output"),
        NodeKind::Initializer => ("w", "Constant"),
        NodeKind::Operator => unreachable!("operators are built by operator_node"),
    }
}

fn value_node<D: DetailPayload>(
    value: &Value,
    kind: NodeKind,
    identity: &Identity,
    graph: &Graph,
    index: Option<&DetailIndex<'_>>,
) -> RenderNode<D> {
    let (prefix, _) = value_role(kind);
    let name = value.display_name();
    let ty = value.ty.display();
    let args = if kind == NodeKind::Initializer {
        value
            .initializer
            .as_ref()
            .map(|meta| {
                vec![
                    ("type".to_owned(), meta.data_type.name().to_owned()),
                    ("shape".to_owned(), dims_display(&meta.dims)),
                ]
            })
            .unwrap_or_default()
    } else {
        vec![("type".to_owned(), ty.clone())]
    };
    RenderNode {
        id: format!("{prefix}:{name}"),
        label: name.clone(),
        category: (kind == NodeKind::Initializer).then(|| "constant".to_owned()),
        chips: Vec::new(),
        weight_status: Vec::new(),
        args,
        status: identity.value_status(&name),
        kind,
        detail: D::value(value, kind, graph, index),
    }
}

fn value_detail(
    value: &Value,
    kind: NodeKind,
    graph: &Graph,
    index: &DetailIndex<'_>,
) -> NodeDetail {
    let (_, op_type) = value_role(kind);
    let initializer = kind == NodeKind::Initializer;
    NodeDetail {
        kind,
        schema_version: None,
        input_names: Vec::new(),
        output_names: if initializer {
            vec!["value".to_owned()]
        } else {
            Vec::new()
        },
        op_id: op_type.to_owned(),
        op_type: op_type.to_owned(),
        domain: String::new(),
        name: value.display_name(),
        overload: String::new(),
        doc_string: String::new(),
        inputs: Vec::new(),
        outputs: if initializer {
            vec![value_ref(value, graph, index)]
        } else {
            Vec::new()
        },
        attributes: Vec::new(),
        subgraph_count: 0,
        metadata: Vec::new(),
        input_shapes: Vec::new(),
        output_shapes: vec![value.ty.display()],
    }
}

// ---------------------------------------------------------------------------
// 值 / 属性 / 元信息
// ---------------------------------------------------------------------------

fn value_ref(value: &Value, graph: &Graph, layout: &DetailIndex) -> ValueRef {
    let initializer = if let Some(meta) = &value.initializer {
        let tensor = layout.tensors.get(value.name.as_str()).copied();
        let values = tensor.and_then(Initializer::values);
        if tensor.is_some_and(Initializer::sparse) {
            let mut view = tensor_meta_view(meta, None, "Initializer");
            if let Some((proto, stored)) =
                values.and_then(|p| Some((p, TensorMeta::from_proto(p).ok()?)))
            {
                view.sparse_values = Some(stored.elements);
                view.preview = preview::tensor_preview(proto, &stored, 64);
            }
            Some(view)
        } else {
            Some(tensor_meta_view(meta, values, "Initializer"))
        }
    } else {
        value
            .producer
            .and_then(|id| graph.node(id))
            .filter(|node| node.op_type == "Constant" && node.domain == "ai.onnx")
            .and_then(|node| constant_tensor(layout.proto, node))
            .and_then(|t| tensor_view(t, "Constant"))
    };
    let info = layout.info.get(value.name.as_str()).copied();
    ValueRef {
        description: info
            .map(|p| loom_onnx::tensor::get_string(p, "doc_string"))
            .unwrap_or_default(),
        denotation: info
            .and_then(|p| message(p, "type"))
            .map(|t| loom_onnx::tensor::get_string(t, "denotation"))
            .unwrap_or_default(),
        quantization: layout
            .annotations
            .get(value.name.as_str())
            .map(|a| {
                meta_pairs(&loom_onnx::tensor::get_entries(
                    a,
                    "quant_parameter_tensor_names",
                ))
            })
            .unwrap_or_default(),
        id: value.id.to_string(),
        name: value.name.clone(),
        ty: value.ty.display(),
        initializer,
        is_graph_input: value.is_graph_input(),
        is_graph_output: value.is_graph_output(),
    }
}

fn tensor_view(t: &DynamicMessage, category: &str) -> Option<TensorMetaView> {
    Some(tensor_meta_view(
        &TensorMeta::from_proto(t).ok()?,
        Some(t),
        category,
    ))
}

fn tensor_meta_view(
    meta: &TensorMeta,
    proto: Option<&DynamicMessage>,
    category: &str,
) -> TensorMetaView {
    TensorMetaView {
        location: None,
        category: category.to_owned(),
        preview: proto.and_then(|t| preview::tensor_preview(t, meta, 64)),
        data_type: meta.data_type.name().to_owned(),
        dims: meta.dims.clone(),
        elements: meta.elements,
        sparse_values: None,
        source: data_source_label(meta.source).to_owned(),
        byte_len: meta.byte_len,
        external_file: meta.external_file.clone(),
    }
}

fn data_source_label(source: DataSource) -> &'static str {
    match source {
        DataSource::RawData => "raw_data",
        DataSource::TypedData => "typed_data",
        DataSource::External => "external",
        DataSource::Segmented => "segmented",
        DataSource::Empty => "empty",
    }
}

fn attribute_tensors(a: &DynamicMessage) -> impl Iterator<Item = &DynamicMessage> {
    message(a, "t")
        .into_iter()
        .chain(messages(a, "tensors"))
        .chain(
            message(a, "sparse_tensor")
                .into_iter()
                .chain(messages(a, "sparse_tensors"))
                .flat_map(|s| {
                    [message(s, "values"), message(s, "indices")]
                        .into_iter()
                        .flatten()
                }),
        )
}

/// 与 Netron 的文本预览上限一致。仅在用户请求时读取长预览。
pub fn expanded_preview(
    model: &Model,
    name: &str,
    location: Option<[usize; 3]>,
) -> Option<Vec<String>> {
    let g = model.graph().ok()?;
    let tensor = if let Some([node, attr, index]) = location {
        let n = list(g, "node").get(node)?.as_message()?;
        attribute_tensors(list(n, "attribute").get(attr)?.as_message()?).nth(index)?
    } else {
        messages(g, "initializer")
            .find(|t| stored(t, "name").and_then(|v| v.as_str()) == Some(name))
            .or_else(|| {
                messages(g, "sparse_initializer")
                    .filter_map(|sparse| message(sparse, "values"))
                    .find(|t| stored(t, "name").and_then(|v| v.as_str()) == Some(name))
            })
            .or_else(|| {
                let n = messages(g, "node").find(|n| {
                    stored(n, "op_type").and_then(|v| v.as_str()) == Some("Constant")
                        && list(n, "output").first().and_then(|v| v.as_str()) == Some(name)
                })?;
                attribute_tensors(messages(n, "attribute").next()?).next()
            })?
    };
    preview::tensor_preview(tensor, &TensorMeta::from_proto(tensor).ok()?, 10_000)
}

fn attr_view(
    node: usize,
    attr: usize,
    attribute: &Attribute,
    proto: Option<&DynamicMessage>,
    data_type: bool,
    value: String,
) -> AttrView {
    let tensors = proto
        .into_iter()
        .flat_map(attribute_tensors)
        .enumerate()
        .filter_map(|(index, t)| {
            let mut view = tensor_view(t, "Tensor")?;
            view.location = Some([node, attr, index]);
            Some(view)
        })
        .collect();
    AttrView {
        description: attribute.doc_string.clone(),
        tensors,
        name: attribute.name.clone(),
        value,
        kind: if data_type {
            "DataType"
        } else {
            attribute_kind(&attribute.value)
        }
        .to_owned(),
    }
}

/// 图上和详情中的属性值必须采用同一种文字格式，排序时才不会产生假差异。
fn attribute_display_value(value: &AttributeValue, data_type: bool) -> String {
    match value {
        AttributeValue::Int(v) if data_type => {
            let ty = loom_onnx::tensor::DataType::from_raw(*v as i32);
            if matches!(ty, loom_onnx::tensor::DataType::Unknown(_)) {
                v.to_string()
            } else {
                ty.name().to_owned()
            }
        }
        AttributeValue::Ints(v) => format!("{v:?}"),
        AttributeValue::Floats(v) => format!(
            "[{}]",
            v.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(", ")
        ),
        AttributeValue::Strings(v) => format!("{v:?}"),
        AttributeValue::Types(v) => format!(
            "[{}]",
            v.iter()
                .map(|ty| ty.display())
                .collect::<Vec<_>>()
                .join(", ")
        ),
        _ => value.display(),
    }
}

fn attribute_kind(value: &AttributeValue) -> &'static str {
    match value {
        AttributeValue::Float(_) => "float",
        AttributeValue::Int(_) => "int",
        AttributeValue::String(_) => "string",
        AttributeValue::Tensor(_) => "tensor",
        AttributeValue::Subgraph(_) => "subgraph",
        AttributeValue::SparseTensor(_) => "sparse_tensor",
        AttributeValue::Type(_) => "type",
        AttributeValue::Floats(_) => "floats",
        AttributeValue::Ints(_) => "ints",
        AttributeValue::Strings(_) => "strings",
        AttributeValue::Tensors(_) => "tensors",
        AttributeValue::Subgraphs(_) => "subgraphs",
        AttributeValue::SparseTensors(_) => "sparse_tensors",
        AttributeValue::Types(_) => "types",
        AttributeValue::Ref(_) => "ref",
        AttributeValue::Unknown { .. } => "unknown",
    }
}

fn source_view(graph: &Graph, id: Option<ValueId>) -> Option<ValueSourceView> {
    let id = id?;
    let value = graph.value(id)?;
    let name = value.display_name();
    Some(match classify(graph, id) {
        ValueKind::Empty => return None,
        ValueKind::Initializer => ValueSourceView::Initializer { name },
        ValueKind::GraphInput => ValueSourceView::GraphInput { name },
        ValueKind::OuterScope => ValueSourceView::OuterScope { name },
        ValueKind::Missing => ValueSourceView::Missing { name },
        ValueKind::Produced(id) => {
            let node = graph.node(id).map_or_else(
                || id.to_string(),
                |node| {
                    if node.name.is_empty() {
                        format!("{} ({id})", node.op_type)
                    } else {
                        node.name.clone()
                    }
                },
            );
            ValueSourceView::Produced {
                name,
                node,
                output_slot: value.producer_slot,
            }
        }
    })
}

fn dims_display(dims: &[i64]) -> String {
    let parts: Vec<String> = dims.iter().map(ToString::to_string).collect();
    format!("[{}]", parts.join(", "))
}

fn meta_pairs(entries: &[(String, String)]) -> Vec<MetaPair> {
    entries
        .iter()
        .map(|(key, value)| MetaPair {
            key: key.clone(),
            value: value.clone(),
        })
        .collect()
}

fn model_meta(model: &Model, graph: &Graph) -> ModelMeta {
    let (path, file_name) = match model.origin() {
        loom_onnx::model::ModelOrigin::File { path, .. } => (
            Some(path.display().to_string()),
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
        ),
        loom_onnx::model::ModelOrigin::Memory { .. } => (None, String::new()),
    };

    ModelMeta {
        path,
        file_name,
        size: model.raw_bytes().len() as u64,
        ir_version: model.ir_version(),
        model_version: model.model_version(),
        producer: model.producer_name(),
        producer_version: model.producer_version(),
        domain: model.domain(),
        doc_string: model.doc_string(),
        metadata: meta_pairs(&model.metadata()),
        opsets: model
            .opsets()
            .iter()
            .map(|import| OpsetView {
                domain: import.domain.clone(),
                display_domain: loom_onnx::opset_meta::domain_display(&import.raw_domain)
                    .to_owned(),
                version: import.version,
            })
            .collect(),
        function_count: model.function_count(),
        graph_name: graph.name.clone(),
    }
}

fn issue_view(issue: &GraphIssue) -> IssueView {
    match issue {
        GraphIssue::UnknownInput { node, slot, name } => IssueView {
            kind: "unknown_input".to_owned(),
            message: format!("节点 {node} 的第 {slot} 个输入引用了不存在的值 `{name}`"),
        },
        GraphIssue::DuplicateProducer {
            name,
            first,
            second,
        } => IssueView {
            kind: "duplicate_producer".to_owned(),
            message: format!("值 `{name}` 被多个节点生产：{first} 与 {second}"),
        },
        GraphIssue::UnproducedOutput { name } => IssueView {
            kind: "unproduced_output".to_owned(),
            message: format!("图输出 `{name}` 没有任何生产者"),
        },
        GraphIssue::InitializerConflict { name, node } => IssueView {
            kind: "initializer_conflict".to_owned(),
            message: format!("initializer `{name}` 与节点 {node} 的输出重名"),
        },
    }
}

// ---------------------------------------------------------------------------
// diff 汇总
// ---------------------------------------------------------------------------

fn port_changes(
    left: &Graph,
    right: &Graph,
    changes: &[loom_diff::ValueChange],
) -> Vec<PortChangeView> {
    changes
        .iter()
        .map(|change| PortChangeView {
            name: change.name.clone(),
            left: change
                .left
                .and_then(|id| left.value(id))
                .map(|value| value.ty.display()),
            right: change
                .right
                .and_then(|id| right.value(id))
                .map(|value| value.ty.display()),
            source: change.source_changed.then(|| PortSourceChangeView {
                left: source_view(left, change.left),
                right: source_view(right, change.right),
            }),
        })
        .collect()
}

/// 数一侧视图里处于 `status` 的伪节点（图输入 / 图输出 / initializer）。
///
/// 伪节点不参与 `Diff` 的配对，所以它们的 added/removed 只能从视图里数。
/// 从视图数而不是重算一遍 `left_only_names` / `right_only_names`，是为了
/// 让摘要与图上实际着色的是同一批节点 —— 两个来源必然对不齐。
/// 图输出权重已有独立节点，不能再通过权重报告重复计数。
fn count_values(
    view: &GraphView<impl Sized>,
    graph: &Graph,
    weights: &[WeightDiffView],
    status: DiffStatus,
) -> usize {
    let outputs: HashSet<_> = graph
        .values
        .iter()
        .filter(|v| v.is_initializer() && v.is_graph_output())
        .map(|v| v.name.as_str())
        .collect();
    let visible = view
        .nodes
        .iter()
        .filter(|n| n.kind != NodeKind::Operator && n.status == status)
        .count();
    visible
        + weights
            .iter()
            .filter(|w| w.status == status && !outputs.contains(w.name.as_str()))
            .count()
}

fn count_operators(view: &GraphView<impl Sized>, status: DiffStatus) -> usize {
    view.nodes
        .iter()
        .filter(|node| node.kind == NodeKind::Operator && node.status == status)
        .count()
}

fn meta_note<T: ToString + PartialEq>(
    kind: MetaNoteKind,
    name: Option<&str>,
    left: Option<T>,
    right: Option<T>,
) -> Option<MetaNote> {
    (left != right).then(|| MetaNote {
        kind,
        name: name.map(str::to_owned),
        left: left.map(|value| value.to_string()),
        right: right.map(|value| value.to_string()),
    })
}

fn meta_notes(left: &Model, right: &Model) -> Vec<MetaNote> {
    let mut notes = Vec::new();
    notes.extend(meta_note(
        MetaNoteKind::IrVersion,
        None,
        Some(left.ir_version()),
        Some(right.ir_version()),
    ));
    let left_opsets: HashMap<String, i64> = left
        .opsets()
        .iter()
        .map(|import| (import.domain.clone(), import.version))
        .collect();
    let right_opsets: HashMap<String, i64> = right
        .opsets()
        .iter()
        .map(|import| (import.domain.clone(), import.version))
        .collect();
    let mut domains: Vec<&String> = left_opsets.keys().chain(right_opsets.keys()).collect();
    domains.sort();
    domains.dedup();
    for domain in domains {
        notes.extend(meta_note(
            MetaNoteKind::Opset,
            Some(domain),
            left_opsets.get(domain),
            right_opsets.get(domain),
        ));
    }
    notes.extend(meta_note(
        MetaNoteKind::ModelVersion,
        None,
        Some(left.model_version()),
        Some(right.model_version()),
    ));
    // `metadata_props` 是放模型版本/来源这类自定义信息的标准位置（用户明确
    // 要求版本信息存这里），所以它属于「模型信息差异」，不能漏。
    // 按 key 建表比较，避免条目顺序不同产生假差异。
    let left_entries = left.metadata();
    let right_entries = right.metadata();
    let left_metadata: HashMap<&str, &str> = left_entries
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect();
    let right_metadata: HashMap<&str, &str> = right_entries
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect();
    let mut metadata_keys: Vec<&str> = left_metadata
        .keys()
        .chain(right_metadata.keys())
        .copied()
        .collect();
    metadata_keys.sort_unstable();
    metadata_keys.dedup();
    for key in metadata_keys {
        notes.extend(meta_note(
            MetaNoteKind::MetadataProps,
            Some(key),
            left_metadata.get(key),
            right_metadata.get(key),
        ));
    }
    notes
}

#[cfg(test)]
mod tests {
    use prost_reflect::prost::Message as _;
    use prost_reflect::{DynamicMessage, Value as ProtoValue};

    use loom_onnx::tensor::DataType;

    use super::*;

    // ---- 构造最小 ONNX 模型（用 descriptor，避免手写 wire 字节）----

    fn value_info(name: &str, dims: &[i64]) -> DynamicMessage {
        let mut info = DynamicMessage::new(loom_onnx::descriptor::value_info_descriptor());
        info.set_field_by_name("name", ProtoValue::String(name.to_owned()));

        // 注意：这里必须是 `onnx.TypeProto.Tensor`，不是 `TensorShapeProto`。
        // 之前误用了 TENSOR_SHAPE，`set_field_by_name("elem_type"/"shape")`
        // 在不存在的字段上会**静默失败**（prost-reflect 不报错），于是造出来的
        // 模型类型全是 Undefined/None —— 测试里两边同型时看不出来，
        // 一旦要断言"同名不同类型"就会假阴性。
        let mut tensor = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::TYPE_PROTO_TENSOR,
        ));
        let mut shape = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::TENSOR_SHAPE,
        ));
        let dims: Vec<ProtoValue> = dims
            .iter()
            .map(|dim| {
                let mut dimension = DynamicMessage::new(loom_onnx::descriptor::message(
                    loom_onnx::descriptor::DIMENSION,
                ));
                dimension.set_field_by_name("dim_value", ProtoValue::I64(*dim));
                ProtoValue::Message(dimension)
            })
            .collect();
        shape.set_field_by_name("dim", ProtoValue::List(dims));
        tensor.set_field_by_name("elem_type", ProtoValue::I32(DataType::Float.as_raw()));
        tensor.set_field_by_name("shape", ProtoValue::Message(shape));

        let mut type_proto = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::TYPE_PROTO,
        ));
        type_proto.set_field_by_name("tensor_type", ProtoValue::Message(tensor));
        info.set_field_by_name("type", ProtoValue::Message(type_proto));
        info
    }

    fn node(op_type: &str, inputs: &[&str], outputs: &[&str]) -> DynamicMessage {
        let mut node = DynamicMessage::new(loom_onnx::descriptor::node_descriptor());
        node.set_field_by_name("op_type", ProtoValue::String(op_type.to_owned()));
        node.set_field_by_name(
            "input",
            ProtoValue::List(
                inputs
                    .iter()
                    .map(|name| ProtoValue::String((*name).to_owned()))
                    .collect(),
            ),
        );
        node.set_field_by_name(
            "output",
            ProtoValue::List(
                outputs
                    .iter()
                    .map(|name| ProtoValue::String((*name).to_owned()))
                    .collect(),
            ),
        );
        node
    }

    fn weight(name: &str, dims: &[i64]) -> DynamicMessage {
        let mut tensor = DynamicMessage::new(loom_onnx::descriptor::tensor_descriptor());
        tensor.set_field_by_name("name", ProtoValue::String(name.to_owned()));
        tensor.set_field_by_name("data_type", ProtoValue::I32(DataType::Float.as_raw()));
        tensor.set_field_by_name(
            "dims",
            ProtoValue::List(dims.iter().map(|dim| ProtoValue::I64(*dim)).collect()),
        );
        tensor
    }

    fn set_list(graph: &mut DynamicMessage, field: &str, items: Vec<DynamicMessage>) {
        graph.set_field_by_name(
            field,
            ProtoValue::List(items.into_iter().map(ProtoValue::Message).collect()),
        );
    }

    /// 默认域（`ai.onnx`）的 opset 导入。视图按它查输入槽位名（X/W/B）。
    fn set_default_opset(model: &mut DynamicMessage, version: i64) {
        let mut opset = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::OPERATOR_SET_ID,
        ));
        opset.set_field_by_name("domain", ProtoValue::String(String::new()));
        opset.set_field_by_name("version", ProtoValue::I64(version));
        model.set_field_by_name(
            "opset_import",
            ProtoValue::List(vec![ProtoValue::Message(opset)]),
        );
    }

    /// 带一个 float 标量数据的 initializer（dims 为空）。
    fn scalar_weight(name: &str, value: f32) -> DynamicMessage {
        let mut tensor = weight(name, &[]);
        tensor.set_field_by_name("float_data", ProtoValue::List(vec![ProtoValue::F32(value)]));
        tensor
    }

    fn float_weight(name: &str, dims: &[i64], values: &[f32]) -> DynamicMessage {
        let mut tensor = weight(name, dims);
        let mut raw = Vec::new();
        for value in values {
            raw.extend(value.to_le_bytes());
        }
        tensor.set_field_by_name("raw_data", ProtoValue::Bytes(raw.into()));
        tensor
    }

    fn compare_protos(left: DynamicMessage, right: DynamicMessage) -> DiffView<NodeSummary> {
        let left = Model::from_bytes(left.encode_to_vec()).unwrap();
        let right = Model::from_bytes(right.encode_to_vec()).unwrap();
        let lg = Graph::from_model(&left).unwrap();
        let rg = Graph::from_model(&right).unwrap();
        build_diff_summary(&left, &lg, &right, &rg, &loom_diff::diff(&lg, &rg)).unwrap()
    }

    fn model_with_local_function(body_op: &str) -> DynamicMessage {
        use loom_onnx::descriptor;
        let mut call = node("LocalActivation", &["x"], &["y"]);
        call.set_field_by_name("domain", ProtoValue::String("local.test".into()));
        let mut graph = DynamicMessage::new(descriptor::graph_descriptor());
        set_list(&mut graph, "input", vec![value_info("x", &[2])]);
        set_list(&mut graph, "output", vec![value_info("y", &[2])]);
        set_list(&mut graph, "node", vec![call]);
        let mut function = DynamicMessage::new(descriptor::message(descriptor::FUNCTION));
        function.set_field_by_name("domain", ProtoValue::String("local.test".into()));
        function.set_field_by_name("name", ProtoValue::String("LocalActivation".into()));
        for (field, name) in [("input", "X"), ("output", "Y")] {
            function.set_field_by_name(
                field,
                ProtoValue::List(vec![ProtoValue::String(name.into())]),
            );
        }
        set_default_opset(&mut function, 17);
        set_list(&mut function, "node", vec![node(body_op, &["X"], &["Y"])]);
        let mut model = DynamicMessage::new(descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(8));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        let mut custom_opset =
            DynamicMessage::new(descriptor::message(descriptor::OPERATOR_SET_ID));
        custom_opset.set_field_by_name("domain", ProtoValue::String("local.test".into()));
        custom_opset.set_field_by_name("version", ProtoValue::I64(1));
        model
            .get_field_by_name_mut("opset_import")
            .unwrap()
            .as_list_mut()
            .unwrap()
            .push(ProtoValue::Message(custom_opset));
        set_list(&mut model, "functions", vec![function]);
        model
    }

    fn model_with_sparse_weight(value: f32, index: Option<i64>) -> DynamicMessage {
        use loom_onnx::descriptor;
        let mut sparse = DynamicMessage::new(descriptor::message(descriptor::SPARSE_TENSOR));
        sparse.set_field_by_name("dims", ProtoValue::List(vec![ProtoValue::I64(2)]));
        sparse.set_field_by_name(
            "values",
            ProtoValue::Message(float_weight("w", &[1], &[value])),
        );
        if let Some(index) = index {
            let mut indices = weight("", &[1]);
            indices.set_field_by_name("data_type", ProtoValue::I32(DataType::Int64.as_raw()));
            indices.set_field_by_name("int64_data", ProtoValue::List(vec![ProtoValue::I64(index)]));
            sparse.set_field_by_name("indices", ProtoValue::Message(indices));
        }
        let mut graph = DynamicMessage::new(descriptor::graph_descriptor());
        set_list(&mut graph, "input", vec![value_info("x", &[2])]);
        set_list(&mut graph, "output", vec![value_info("y", &[2])]);
        set_list(&mut graph, "node", vec![node("Add", &["x", "w"], &["y"])]);
        set_list(&mut graph, "sparse_initializer", vec![sparse]);
        let mut model = DynamicMessage::new(descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(8));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        model
    }

    #[test]
    fn a_local_function_body_change_is_not_an_empty_diff() {
        let left = model_with_local_function("Relu");
        let right = model_with_local_function("Sigmoid");
        assert!(compare_protos(left.clone(), left.clone()).summary.empty);
        let view = compare_protos(left, right);
        assert!(!view.summary.empty);
        assert_eq!(view.functions.len(), 1);
        assert_eq!(view.functions[0].status, DiffStatus::Changed);
        assert_eq!(view.functions[0].domain, "local.test");
        assert_eq!(view.functions[0].name, "LocalActivation");
        assert_eq!(view.summary.changed, 0);
    }

    #[test]
    fn local_function_overloads_are_paired_independently_of_declaration_order() {
        let mut left = model_with_local_function("Relu");
        let original = messages(&left, "functions").next().unwrap().clone();
        let mut cpu = original.clone();
        cpu.set_field_by_name("overload", ProtoValue::String("cpu".into()));
        let mut gpu = original.clone();
        gpu.set_field_by_name("overload", ProtoValue::String("gpu".into()));
        set_list(
            &mut left,
            "functions",
            vec![original.clone(), cpu.clone(), gpu.clone()],
        );
        let mut right = left.clone();
        set_list(
            &mut right,
            "functions",
            vec![gpu.clone(), cpu.clone(), original.clone()],
        );
        assert!(compare_protos(left.clone(), right.clone()).summary.empty);

        let mut other = gpu;
        other.set_field_by_name("overload", ProtoValue::String("other".into()));
        set_list(&mut right, "functions", vec![other, cpu, original]);
        let view = compare_protos(left, right);
        assert_eq!(
            view.functions
                .iter()
                .map(|f| (f.overload.as_str(), f.status))
                .collect::<Vec<_>>(),
            [("gpu", DiffStatus::Removed), ("other", DiffStatus::Added)]
        );
    }

    #[test]
    fn unsupported_training_data_and_ambiguous_definitions_keep_comparison_open() {
        use crate::dto::UncomparedKind;
        let left = model_with_local_function("Relu");
        let mut right = left.clone();
        let function = messages(&right, "functions").next().unwrap().clone();
        set_list(&mut right, "functions", vec![function.clone(), function]);
        set_list(
            &mut right,
            "training_info",
            vec![DynamicMessage::new(loom_onnx::descriptor::message(
                "onnx.TrainingInfoProto",
            ))],
        );
        let view = compare_protos(left, right);
        assert!(!view.summary.empty);
        assert!(
            view.functions.is_empty(),
            "ambiguous candidates must not be declared changed"
        );
        assert_eq!(
            view.summary
                .uncompared
                .iter()
                .map(|gap| (gap.kind, gap.left, gap.right))
                .collect::<Vec<_>>(),
            [
                (UncomparedKind::TrainingGraphs, 0, 1),
                (UncomparedKind::InvalidDefinitions, 0, 1),
            ]
        );
    }

    #[test]
    fn sparse_weight_values_and_indices_are_compared_independently() {
        let left = model_with_sparse_weight(1.0, Some(1));
        assert!(compare_protos(left.clone(), left.clone()).summary.empty);
        for (right, part) in [
            (
                model_with_sparse_weight(2.0, Some(1)),
                crate::dto::SparseChange::Values,
            ),
            (
                model_with_sparse_weight(1.0, Some(0)),
                crate::dto::SparseChange::Indices,
            ),
        ] {
            let view = compare_protos(left.clone(), right);
            assert!(!view.summary.empty);
            assert_eq!(view.weights.len(), 1);
            assert_eq!(view.weights[0].name, "w");
            assert_eq!(view.weights[0].verification, WeightVerification::Verified);
            assert_eq!(view.weights[0].sparse_changes, [part]);
            let preview = view.weights[0].left.as_ref().unwrap();
            assert!(preview.sparse);
            assert_eq!(preview.dims, [2]);
            assert_eq!(preview.preview.as_deref().unwrap(), ["1"]);
            assert_eq!(view.weights[0].consumers[0].node_id, "n0");
        }
        let view = compare_protos(left.clone(), model_with_sparse_weight(1.0, None));
        assert!(!view.summary.empty);
        assert_eq!(view.weights[0].verification, WeightVerification::Unverified);
        assert_eq!(
            view.weights[0].unverified_sparse_parts,
            [crate::dto::SparseChange::Indices]
        );
        let view = compare_protos(left, model_with_sparse_weight(2.0, None));
        assert_eq!(view.weights[0].verification, WeightVerification::Partial);
        assert_eq!(
            view.weights[0].sparse_changes,
            [crate::dto::SparseChange::Values]
        );
        assert_eq!(
            view.weights[0].unverified_sparse_parts,
            [crate::dto::SparseChange::Indices]
        );
    }

    #[test]
    fn absent_or_truncated_inline_weights_are_unverified() {
        for w in [weight("w", &[2]), float_weight("w", &[2], &[1.0])] {
            let model = compare_fixture(
                &[("x", &[2])],
                vec![node("Add", &["x", "w"], &["y"])],
                vec![w],
            );
            let view = compare_models(&model, &model);
            assert!(!view.summary.empty);
            assert_eq!(view.weights[0].verification, WeightVerification::Unverified);
        }
    }

    /// Same `x -> Conv(x, w) -> h -> Relu(h) -> y` graph with explicit float
    /// weights. Values differ only in the initializer payload.
    fn model_bytes_with_weights(left_weights: &[f32], right_weights: &[f32]) -> (Vec<u8>, Vec<u8>) {
        let make = |values: &[f32]| {
            let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
            graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
            set_list(&mut graph, "input", vec![value_info("x", &[1, 3, 8, 8])]);
            set_list(&mut graph, "output", vec![value_info("y", &[1, 3, 8, 8])]);
            set_list(
                &mut graph,
                "node",
                vec![
                    node("Conv", &["x", "w"], &["h"]),
                    node("Relu", &["h"], &["y"]),
                ],
            );
            set_list(
                &mut graph,
                "initializer",
                vec![float_weight("w", &[3, 3, 1, 1], values)],
            );
            let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
            model.set_field_by_name("ir_version", ProtoValue::I64(7));
            model.set_field_by_name("graph", ProtoValue::Message(graph));
            set_default_opset(&mut model, 17);
            model.encode_to_vec()
        };
        (make(left_weights), make(right_weights))
    }

    fn weight_diff(bytes: (Vec<u8>, Vec<u8>)) -> DiffView {
        let lm = Model::from_bytes(bytes.0).expect("decode left");
        let rm = Model::from_bytes(bytes.1).expect("decode right");
        let lg = Graph::from_model(&lm).expect("left ir");
        let rg = Graph::from_model(&rm).expect("right ir");
        let d = loom_diff::diff(&lg, &rg);
        assert!(d.is_empty(), "weights must not create operator changes");
        build_diff_view(&lm, &lg, &rm, &rg, &d).expect("weight view")
    }

    /// 带 `value` 张量属性的 Constant 节点。
    fn constant_node(output: &str, dims: &[i64]) -> DynamicMessage {
        let mut attr = DynamicMessage::new(loom_onnx::descriptor::attribute_descriptor());
        attr.set_field_by_name("name", ProtoValue::String("value".to_owned()));
        attr.set_field_by_name("type", ProtoValue::EnumNumber(4)); // TENSOR
        attr.set_field_by_name("t", ProtoValue::Message(weight("c", dims)));
        let mut n = node("Constant", &[], &[output]);
        n.set_field_by_name(
            "attribute",
            ProtoValue::List(vec![ProtoValue::Message(attr)]),
        );
        n
    }

    /// `x -> Conv(x, w) -> h -> Relu(h) -> y`
    fn model_bytes(extra_relu: bool) -> Vec<u8> {
        model_bytes_with(extra_relu, &[])
    }

    /// 同上，但可以额外挂 `metadata_props`（`(key, value)` 顺序保留）。
    fn model_bytes_with(extra_relu: bool, metadata: &[(&str, &str)]) -> Vec<u8> {
        model_bytes_with_shape(extra_relu, metadata, &[1, 3, 8, 8])
    }

    /// 同 `model_bytes_with`，但图输入的 shape 可指定 —— 用来造"同名不同型"的差异。
    fn model_bytes_with_shape(
        extra_relu: bool,
        metadata: &[(&str, &str)],
        input_dims: &[i64],
    ) -> Vec<u8> {
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "input", vec![value_info("x", input_dims)]);
        set_list(&mut graph, "output", vec![value_info("y", &[1, 3, 8, 8])]);

        let mut nodes = vec![node("Conv", &["x", "w"], &["h"])];
        if extra_relu {
            nodes.push(node("Sigmoid", &["h"], &["s"]));
            nodes.push(node("Relu", &["s"], &["y"]));
        } else {
            nodes.push(node("Relu", &["h"], &["y"]));
        }
        set_list(&mut graph, "node", nodes);
        set_list(
            &mut graph,
            "initializer",
            vec![float_weight("w", &[3, 3, 1, 1], &[0.; 9])],
        );

        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("model_version", ProtoValue::I64(1));
        model.set_field_by_name("producer_name", ProtoValue::String("loom-test".to_owned()));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        if !metadata.is_empty() {
            let entries: Vec<ProtoValue> = metadata
                .iter()
                .map(|(key, value)| {
                    let mut entry = DynamicMessage::new(loom_onnx::descriptor::message(
                        loom_onnx::descriptor::STRING_STRING_ENTRY,
                    ));
                    entry.set_field_by_name("key", ProtoValue::String((*key).to_owned()));
                    entry.set_field_by_name("value", ProtoValue::String((*value).to_owned()));
                    ProtoValue::Message(entry)
                })
                .collect();
            model.set_field_by_name("metadata_props", ProtoValue::List(entries));
        }
        model.encode_to_vec()
    }

    #[test]
    #[ignore = "requires local optimized_c8.onnx"]
    fn optimized_reshape_details() {
        let model = Model::from_path("../../example/optimized_c8.onnx").unwrap();
        let graph = Graph::from_model(&model).unwrap();
        let view = build_graph_view(&model, &graph).unwrap();
        let large = view
            .nodes
            .iter()
            .flat_map(|n| n.detail.inputs.iter().flatten())
            .find(|v| {
                v.initializer
                    .as_ref()
                    .is_some_and(|t| t.elements > 10_000 && t.preview.is_some())
            })
            .unwrap();
        let full = expanded_preview(&model, &large.name, None).unwrap();
        assert_eq!(full.len(), 10_000);
        assert_eq!(
            &full[..64],
            large
                .initializer
                .as_ref()
                .unwrap()
                .preview
                .as_ref()
                .unwrap()
        );
        let d = &view
            .nodes
            .iter()
            .find(|n| n.detail.name == "/visual/block2/deep/Reshape_1")
            .unwrap()
            .detail;
        assert_eq!(d.schema_version, Some(5));
        assert_eq!(d.input_names, ["data", "shape"]);
        assert_eq!(d.output_names, ["reshaped"]);
        let t = d.inputs[1].as_ref().unwrap().initializer.as_ref().unwrap();
        assert_eq!(t.data_type, "int64");
        assert_eq!(t.dims, [5]);
        assert_eq!(t.preview.as_ref().unwrap(), &["1", "10", "24", "56", "56"]);
    }

    #[test]
    fn cast_and_default_attributes() {
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        let op = |name: &str, attr_name: &str, value: i64| {
            let mut n = node(name, &["x"], &[name]);
            let mut a = DynamicMessage::new(loom_onnx::descriptor::attribute_descriptor());
            a.set_field_by_name("name", ProtoValue::String(attr_name.to_owned()));
            a.set_field_by_name("type", ProtoValue::EnumNumber(2));
            a.set_field_by_name("i", ProtoValue::I64(value));
            set_list(&mut n, "attribute", vec![a]);
            n
        };
        set_list(
            &mut graph,
            "node",
            vec![op("Cast", "to", 7), op("CumSum", "exclusive", 0)],
        );
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 13);
        let view = view_of(model.encode_to_vec());
        assert_eq!(node_by_id(&view, "n0").args[0].1, "int64");
        assert_eq!(node_by_id(&view, "n0").detail.attributes[0].value, "int64");
        assert_eq!(node_by_id(&view, "n1").detail.attributes[0].value, "0");
    }

    #[test]
    fn attributes_are_sorted_identically_on_the_graph_and_in_details() {
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        set_list(&mut graph, "input", vec![value_info("x", &[1, 3, 8, 8])]);
        set_list(&mut graph, "output", vec![value_info("y", &[1, 3, 8, 8])]);
        let mut pool = node("AveragePool", &["x"], &["y"]);
        // 故意按模型里的非字母顺序提供，验证展示顺序不依赖文件存储顺序。
        let attrs = [
            ("pads", "ints", 7),
            ("strides", "ints", 7),
            ("dilations", "ints", 7),
            ("kernel_shape", "ints", 7),
            ("auto_pad", "string", 3),
            ("ceil_mode", "int", 2),
        ];
        let mut proto_attributes = Vec::new();
        for (name, kind, field_type) in attrs {
            let mut attr = DynamicMessage::new(loom_onnx::descriptor::attribute_descriptor());
            attr.set_field_by_name("name", ProtoValue::String(name.to_owned()));
            attr.set_field_by_name("type", ProtoValue::EnumNumber(field_type));
            match kind {
                "ints" => {
                    attr.set_field_by_name("ints", ProtoValue::List(vec![ProtoValue::I64(1)]));
                }
                "string" => {
                    attr.set_field_by_name("s", ProtoValue::Bytes(b"NOTSET".to_vec().into()));
                }
                "int" => {
                    attr.set_field_by_name("i", ProtoValue::I64(1));
                }
                _ => unreachable!(),
            }
            proto_attributes.push(attr);
        }
        set_list(&mut pool, "attribute", proto_attributes);
        set_list(&mut graph, "node", vec![pool]);
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("graph", ProtoValue::Message(graph.clone()));
        set_default_opset(&mut model, 22);
        let view = view_of(model.encode_to_vec());
        let pool = node_by_id(&view, "n0");
        assert_eq!(pool.detail.attributes.len(), 6);
        assert_eq!(pool.args.len(), pool.detail.attributes.len());
        assert_eq!(
            pool.args,
            pool.detail
                .attributes
                .iter()
                .map(|a| (a.name.clone(), a.value.clone()))
                .collect::<Vec<_>>()
        );
        let expected = [
            "auto_pad",
            "ceil_mode",
            "dilations",
            "kernel_shape",
            "pads",
            "strides",
        ];
        assert_eq!(
            pool.args
                .iter()
                .map(|(name, _)| name.as_str())
                .collect::<Vec<_>>(),
            expected
        );
        assert_eq!(
            pool.detail
                .attributes
                .iter()
                .map(|a| a.name.as_str())
                .collect::<Vec<_>>(),
            expected
        );
        assert_eq!(pool.args[1].1, "1");
        assert_eq!(pool.detail.attributes[1].value, pool.args[1].1);

        // 属性内张量的按需读取坐标不能随展示排序改变；同时验证排在后面的属性。
        let mut tensor = DynamicMessage::new(loom_onnx::descriptor::tensor_descriptor());
        tensor.set_field_by_name("data_type", ProtoValue::I32(DataType::Float.as_raw()));
        tensor.set_field_by_name("dims", ProtoValue::List(vec![ProtoValue::I64(1)]));
        let mut tensor_attr = DynamicMessage::new(loom_onnx::descriptor::attribute_descriptor());
        tensor_attr.set_field_by_name("name", ProtoValue::String("weight".to_owned()));
        tensor_attr.set_field_by_name("type", ProtoValue::EnumNumber(4));
        tensor_attr.set_field_by_name("t", ProtoValue::Message(tensor));
        let mut first = DynamicMessage::new(loom_onnx::descriptor::attribute_descriptor());
        first.set_field_by_name("name", ProtoValue::String("alpha".to_owned()));
        first.set_field_by_name("type", ProtoValue::EnumNumber(2));
        first.set_field_by_name("i", ProtoValue::I64(7));
        let mut proto = node("Op", &["x"], &["y"]);
        set_list(&mut proto, "attribute", vec![first, tensor_attr]);
        set_list(&mut graph, "node", vec![proto]);
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        let view = view_of(model.encode_to_vec());
        let node = node_by_id(&view, "n0");
        assert_eq!(
            node.args
                .iter()
                .map(|(name, _)| name.as_str())
                .collect::<Vec<_>>(),
            ["alpha", "weight"]
        );
        assert_eq!(node.args[1].1, "float32[1]");
        assert_eq!(node.detail.attributes[0].value, "7");
        assert_eq!(
            node.detail.attributes[1].tensors[0].location,
            Some([0, 1, 0])
        );
    }

    fn view_of(bytes: Vec<u8>) -> GraphView {
        let model = Model::from_bytes(bytes).expect("decode");
        let graph = Graph::from_model(&model).expect("ir");
        build_graph_view(&model, &graph).expect("view")
    }

    /// 与 [`model_bytes`] 相同的算子图，但多挂一个没被任何节点引用的权重。
    ///
    /// 用来构造「算子一模一样、只差一个 initializer」的场景 —— `Diff` 看不见
    /// 这种差异，只有视图层的伪节点计数能反映出来。
    fn model_bytes_with_extra_initializer() -> Vec<u8> {
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "input", vec![value_info("x", &[1, 3, 8, 8])]);
        set_list(&mut graph, "output", vec![value_info("y", &[1, 3, 8, 8])]);
        set_list(
            &mut graph,
            "node",
            vec![
                node("Conv", &["x", "w"], &["h"]),
                node("Relu", &["h"], &["y"]),
            ],
        );
        set_list(
            &mut graph,
            "initializer",
            vec![
                float_weight("w", &[3, 3, 1, 1], &[0.; 9]),
                float_weight("w_extra", &[2, 2], &[0.; 4]),
            ],
        );

        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("model_version", ProtoValue::I64(1));
        model.set_field_by_name("producer_name", ProtoValue::String("loom-test".to_owned()));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        model.encode_to_vec()
    }

    fn node_by_id<'a>(view: &'a GraphView, id: &str) -> &'a RenderNode {
        view.nodes
            .iter()
            .find(|node| node.id == id)
            .unwrap_or_else(|| panic!("no node {id}; have {:?}", ids(view)))
    }

    fn ids(view: &GraphView) -> Vec<&str> {
        view.nodes.iter().map(|node| node.id.as_str()).collect()
    }

    #[test]
    fn single_model_has_expected_nodes_and_edges() {
        let view = view_of(model_bytes(false));

        // 1 个输入 + 1 个输出伪节点 + 2 个算子；initializer 挂在 Conv 的 chip 上。
        assert_eq!(view.stats.nodes, 2);
        assert_eq!(view.stats.initializers, 1);
        assert_eq!(view.stats.virtual_nodes, 2);
        assert_eq!(ids(&view), vec!["in:x", "out:y", "n0", "n1"]);
        assert_eq!(
            node_by_id(&view, "n0").chips,
            vec![("W".to_owned(), "〈3×3×1×1〉".to_owned())]
        );

        // 输入/输出面板不含 initializer。
        assert_eq!(view.inputs.len(), 1);
        assert_eq!(view.inputs[0].node_id, "in:x");
        assert_eq!(view.outputs.len(), 1);
        assert_eq!(view.outputs[0].node_id, "out:y");

        // x→Conv, Conv→Relu, Relu→out:y
        assert_eq!(view.stats.edges, 3);
        assert!(view
            .edges
            .iter()
            .any(|edge| edge.from == "in:x" && edge.to == "n0"));
        assert!(view
            .edges
            .iter()
            .any(|edge| edge.from == "n1" && edge.to == "out:y"));

        // 单模型下一切都是 same。
        assert!(view
            .nodes
            .iter()
            .all(|node| node.status == DiffStatus::Same));
        assert!(view.issues.is_empty());
    }

    #[test]
    fn edges_never_carry_a_label() {
        // 边标签在 2026-12 被移除：值名太长，会盖住节点和连线；而且 grapher
        // 会把 label 的尺寸交给 dagre，dagre 会为它预留空隙，只隐藏 <text> 会
        // 在图上留白。所以这里把"DAG DTO 上没有 label"钉成契约，防止有人
        // 图省事又加回来。
        let view = view_of(model_bytes(true));
        assert!(!view.edges.is_empty(), "夹具得有边才说明问题");

        let json = serde_json::to_string(&view.edges).expect("序列化");
        assert!(!json.contains("\"label\""), "边上不该有 label 字段：{json}");
    }

    #[test]
    fn operator_detail_carries_values_and_meta() {
        let view = view_of(model_bytes(false));
        let conv = node_by_id(&view, "n0");

        assert_eq!(conv.kind, NodeKind::Operator);
        assert_eq!(conv.label, "Conv");
        assert_eq!(conv.category.as_deref(), Some("layer"));
        assert_eq!(conv.detail.input_names, ["X", "W"]);
        assert_eq!(conv.detail.output_names, ["Y"]);
        assert_eq!(conv.detail.op_id, "Conv");
        assert_eq!(
            conv.detail.domain,
            loom_onnx::opset_meta::DEFAULT_DOMAIN_CANONICAL
        );

        // 两个输入槽位都能解析成 ValueRef，且第二个是 initializer。
        assert_eq!(conv.detail.inputs.len(), 2);
        let first = conv.detail.inputs[0].as_ref().expect("slot 0");
        assert_eq!(first.name, "x");
        assert!(first.is_graph_input);
        let second = conv.detail.inputs[1].as_ref().expect("slot 1");
        assert_eq!(second.name, "w");
        let meta = second.initializer.as_ref().expect("weight meta");
        assert_eq!(meta.data_type, "float32");
        assert_eq!(meta.dims, vec![3, 3, 1, 1]);
        assert_eq!(meta.elements, 9);
        assert_eq!(meta.source, "raw_data");

        // 输出槽位带类型。
        assert_eq!(conv.detail.outputs.len(), 1);
        assert_eq!(conv.detail.outputs[0].name, "h");

        assert_eq!(view.meta.model_version, 1);
        assert_eq!(view.meta.producer, "loom-test");
        assert_eq!(view.meta.ir_version, 7);
        assert_eq!(view.meta.graph_name, "g");
    }

    #[test]
    fn a_single_use_constant_is_folded_into_a_chip() {
        // Constant 的输出只被 Conv 消费、且不是图输出 → 折叠成 Conv 的 W chip。
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "input", vec![value_info("x", &[1, 3, 8, 8])]);
        set_list(&mut graph, "output", vec![value_info("y", &[1, 3, 8, 8])]);
        set_list(
            &mut graph,
            "node",
            vec![
                constant_node("w", &[3, 3, 1, 1]),
                node("Conv", &["x", "w"], &["h"]),
                node("Relu", &["h"], &["y"]),
            ],
        );
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        let view = view_of(model.encode_to_vec());

        let t = node_by_id(&view, "n1").detail.inputs[1]
            .as_ref()
            .unwrap()
            .initializer
            .as_ref()
            .unwrap();
        assert_eq!(t.category, "Constant");
        assert_eq!(t.dims, [3, 3, 1, 1]);
        // 图上没有 Constant 节点：只剩 in:x、out:y、Conv、Relu。
        assert_eq!(ids(&view), vec!["in:x", "out:y", "n1", "n2"]);
        assert_eq!(view.stats.nodes, 2);
        assert_eq!(view.stats.virtual_nodes, 2);
        assert_eq!(view.stats.initializers, 0);
        assert_eq!(
            node_by_id(&view, "n1").chips,
            vec![("W".to_owned(), "〈3×3×1×1〉".to_owned())]
        );
    }

    #[test]
    fn an_initializer_graph_output_keeps_its_w_node() {
        // 没有消费节点可以挂 chip 的 initializer（直接做图输出）仍画 `w:`。
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "output", vec![value_info("y", &[2])]);
        set_list(&mut graph, "initializer", vec![weight("y", &[2])]);
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        let view = view_of(model.encode_to_vec());

        assert_eq!(ids(&view), vec!["w:y", "out:y"]);
        assert_eq!(view.stats.initializers, 1);
        assert_eq!(view.stats.virtual_nodes, 2);
        assert!(view
            .edges
            .iter()
            .any(|edge| edge.from == "w:y" && edge.to == "out:y"));
    }

    #[test]
    fn a_changed_constant_is_not_folded_in_a_diff() {
        let constant_in = |use_sigmoid: bool| {
            let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
            graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
            set_list(&mut graph, "input", vec![value_info("x", &[1, 3, 8, 8])]);
            set_list(&mut graph, "output", vec![value_info("y", &[1, 3, 8, 8])]);
            let mut nodes = vec![
                constant_node("w", &[3, 3, 1, 1]),
                node("Conv", &["x", "w"], &["h"]),
            ];
            nodes.push(if use_sigmoid {
                node("Sigmoid", &["h"], &["y"])
            } else {
                node("Relu", &["h"], &["y"])
            });
            set_list(&mut graph, "node", nodes);
            let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
            model.set_field_by_name("ir_version", ProtoValue::I64(7));
            model.set_field_by_name("graph", ProtoValue::Message(graph));
            set_default_opset(&mut model, 17);
            model.encode_to_vec()
        };
        let left_model = Model::from_bytes(constant_in(false)).expect("decode");
        let right_model = Model::from_bytes(constant_in(true)).expect("decode");
        let left_graph = Graph::from_model(&left_model).expect("ir");
        let right_graph = Graph::from_model(&right_model).expect("ir");
        let diff = loom_diff::diff(&left_graph, &right_graph);
        let view = build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
            .expect("view");

        // Constant 本身两侧 same，但它的输出值语义没变；折叠后 Conv 仍拿 chip。
        // 这里验证 diff 视图里 same 的 Constant 也照样折叠、不影响 Relu→Sigmoid 的差异。
        // Relu 与 Sigmoid 不会被配对（算子类型不同），所以差异是 1 删 1 增。
        assert_eq!(view.summary.same, 1);
        assert_eq!(view.summary.removed, 1);
        assert_eq!(view.summary.added, 1);
        // 输入到 Conv 的边不变，替换后的激活节点各有一条入边和一条出边。
        for (side, status) in [
            (&view.left, DiffStatus::Removed),
            (&view.right, DiffStatus::Added),
        ] {
            assert_eq!(side.edges.iter().filter(|e| e.status == status).count(), 2);
            assert_eq!(
                side.edges
                    .iter()
                    .filter(|e| e.status == DiffStatus::Same)
                    .count(),
                1
            );
        }
        assert!(view
            .left
            .nodes
            .iter()
            .any(|node| node.id == "n1" && node.label == "Conv" && !node.chips.is_empty()));
        assert!(!view.left.nodes.iter().any(|node| node.id == "n0"));
    }

    #[test]
    fn a_shared_or_output_constant_stays_a_node() {
        // 同一 Constant 被两个节点消费 → 不折叠。
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "input", vec![value_info("x", &[1, 3, 8, 8])]);
        set_list(&mut graph, "output", vec![value_info("y", &[1, 3, 8, 8])]);
        set_list(
            &mut graph,
            "node",
            vec![
                constant_node("c", &[1]),
                node("Add", &["x", "c"], &["h"]),
                node("Add", &["h", "c"], &["y"]),
            ],
        );
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        let view = view_of(model.encode_to_vec());
        assert_eq!(ids(&view), vec!["in:x", "out:y", "n0", "n1", "n2"]);
        assert!(node_by_id(&view, "n1").chips.is_empty());

        // 唯一消费者是图输出本身 → 不折叠。
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "output", vec![value_info("c", &[1])]);
        set_list(&mut graph, "node", vec![constant_node("c", &[1])]);
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        let view = view_of(model.encode_to_vec());
        assert_eq!(ids(&view), vec!["out:c", "n0"]);
    }

    #[test]
    fn scalar_initializers_show_their_value_in_the_chip() {
        // 标量 initializer（dims 空）显示数值，而不是形状文本。
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "input", vec![value_info("x", &[2])]);
        set_list(&mut graph, "output", vec![value_info("y", &[2])]);
        set_list(&mut graph, "node", vec![node("Add", &["x", "s"], &["y"])]);
        set_list(&mut graph, "initializer", vec![scalar_weight("s", 1.5)]);
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        let view = view_of(model.encode_to_vec());

        assert_eq!(ids(&view), vec!["in:x", "out:y", "n0"]);
        assert_eq!(
            node_by_id(&view, "n0").chips,
            vec![("B".to_owned(), "1.5".to_owned())]
        );
    }

    #[test]
    fn list_slots_with_several_constants_collapse_to_an_ellipsis_chip() {
        // Concat 的 `inputs` 是 list 槽：多个 initializer 只画一行 `〈…〉`。
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "output", vec![value_info("y", &[2])]);
        set_list(
            &mut graph,
            "node",
            vec![node("Concat", &["a", "b"], &["y"])],
        );
        set_list(
            &mut graph,
            "initializer",
            vec![scalar_weight("a", 1.0), scalar_weight("b", 2.0)],
        );
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        let view = view_of(model.encode_to_vec());

        assert_eq!(ids(&view), vec!["out:y", "n0"]);
        assert_eq!(
            node_by_id(&view, "n0").chips,
            vec![("〈…〉".to_owned(), String::new())]
        );
    }

    #[test]
    fn collapsed_weight_row_marks_changes_after_the_first_input() {
        let make = |b| {
            let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
            set_list(
                &mut graph,
                "node",
                vec![node("Concat", &["a", "b"], &["y"])],
            );
            set_list(
                &mut graph,
                "initializer",
                vec![scalar_weight("a", 1.0), scalar_weight("b", b)],
            );
            let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
            model.set_field_by_name("graph", ProtoValue::Message(graph));
            set_default_opset(&mut model, 17);
            model.encode_to_vec()
        };
        let view = weight_diff((make(2.0), make(3.0)));
        for graph in [&view.left, &view.right] {
            let node = node_by_id(graph, "n0");
            assert_eq!(node.chips.len(), 1);
            assert_eq!(node.weight_status, [DiffStatus::Changed]);
        }
    }

    #[test]
    fn huge_scalar_text_is_truncated() {
        // 标量文本超过 10 个字符截断并加 `…`。
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        graph.set_field_by_name("name", ProtoValue::String("g".to_owned()));
        set_list(&mut graph, "input", vec![value_info("x", &[1])]);
        set_list(&mut graph, "output", vec![value_info("y", &[1])]);
        set_list(&mut graph, "node", vec![node("Add", &["x", "s"], &["y"])]);
        set_list(
            &mut graph,
            "initializer",
            vec![scalar_weight("s", 1.234_567_9e20)],
        );
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(7));
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        set_default_opset(&mut model, 17);
        let view = view_of(model.encode_to_vec());

        let chips = &node_by_id(&view, "n0").chips;
        assert_eq!(chips.len(), 1);
        assert!(chips[0].1.ends_with('…'), "got {:?}", chips[0].1);
        assert_eq!(chips[0].1.chars().count(), 11);
    }

    #[test]
    fn diff_marks_added_nodes_and_shares_ids() {
        let left_model = Model::from_bytes(model_bytes(false)).expect("left");
        let right_model = Model::from_bytes(model_bytes(true)).expect("right");
        let left_graph = Graph::from_model(&left_model).expect("left ir");
        let right_graph = Graph::from_model(&right_model).expect("right ir");
        let diff = loom_diff::diff(&left_graph, &right_graph);

        let view = build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
            .expect("diff view");

        // 右侧多了一个 Sigmoid。
        assert!(view.summary.added >= 1);
        assert!(!view.summary.empty);
        assert_eq!(view.summary.added, 1);

        // 两侧必须有共享 id 的节点（Conv 至少能配上）。
        let left_ids: HashSet<&str> = view.left.nodes.iter().map(|n| n.id.as_str()).collect();
        let right_ids: HashSet<&str> = view.right.nodes.iter().map(|n| n.id.as_str()).collect();
        let shared: Vec<&&str> = left_ids.intersection(&right_ids).collect();
        assert!(!shared.is_empty(), "no shared ids between sides");

        // 只在右侧的节点用 `a` 前缀，且状态是 added。
        let added: Vec<&RenderNode> = view
            .right
            .nodes
            .iter()
            .filter(|node| node.status == DiffStatus::Added)
            .collect();
        assert_eq!(added.len(), 1);
        assert!(added[0].id.starts_with('a'), "{}", added[0].id);

        // 左侧不应出现 added。
        assert!(view
            .left
            .nodes
            .iter()
            .all(|node| node.status != DiffStatus::Added));
    }

    /// 摘要里的数字必须与图上实际着色的节点数一致。
    ///
    /// 曾经出现过「摘要写删除 0，但下方列出 3 个删除节点」：摘要数的是算子，
    /// 而着色把伪节点（图输入/输出/initializer）也算进去了。两者的口径可以
    /// 不同，但**必须各自自洽**，否则用户看到的就是自相矛盾的界面。
    #[test]
    fn summary_counts_match_node_statuses() {
        // 左：Conv + Relu，右：Conv + Sigmoid + Relu（右侧多一个算子、多一个权重）。
        let left_model = Model::from_bytes(model_bytes(false)).expect("left");
        let right_model = Model::from_bytes(model_bytes_with_extra_initializer()).expect("right");
        let left_graph = Graph::from_model(&left_model).expect("left ir");
        let right_graph = Graph::from_model(&right_model).expect("right ir");
        let diff = loom_diff::diff(&left_graph, &right_graph);
        let view = build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
            .expect("diff view");

        let count = |side: &GraphView, status: DiffStatus, pseudo: bool| {
            side.nodes
                .iter()
                .filter(|node| node.status == status)
                .filter(|node| (node.kind != NodeKind::Operator) == pseudo)
                .count()
        };

        // 算子：四个数字全部来自 `Diff`，逐一对齐。
        assert_eq!(
            view.summary.changed,
            count(&view.left, DiffStatus::Changed, false)
        );
        assert_eq!(
            view.summary.removed,
            count(&view.left, DiffStatus::Removed, false)
        );
        assert_eq!(
            view.summary.added,
            count(&view.right, DiffStatus::Added, false)
        );
        assert_eq!(
            view.summary.same,
            count(&view.left, DiffStatus::Same, false)
        );

        // Weights now have their own report, not cards in the graph. Their
        // one-sided additions still belong to the value-node summary count.
        assert!(view
            .left
            .nodes
            .iter()
            .chain(&view.right.nodes)
            .all(|n| n.kind != NodeKind::Initializer));
        assert_eq!(view.summary.added_values, 1, "右侧多了一个权重伪节点");
        assert_eq!(view.summary.removed_values, 0);
        assert_eq!(view.weights.len(), 1);
        assert_eq!(view.weights[0].name, "w_extra");
        assert_eq!(view.weights[0].status, DiffStatus::Added);
    }

    /// 只删一个权重、算子图不变 —— 这类变化 `Diff::is_empty()` 看不见，
    /// 但对用户是实打实的差异，不能报「完全一致」。
    #[test]
    fn dropping_a_weight_is_not_an_empty_diff() {
        let left_model = Model::from_bytes(model_bytes_with_extra_initializer()).expect("left");
        let right_model = Model::from_bytes(model_bytes(false)).expect("right");
        let left_graph = Graph::from_model(&left_model).expect("left ir");
        let right_graph = Graph::from_model(&right_model).expect("right ir");
        let diff = loom_diff::diff(&left_graph, &right_graph);

        // 前提：算子层面确实没有差异（否则这个测试就没在测该测的东西）。
        assert!(diff.is_empty(), "算子节点应当完全一致");

        let view = build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
            .expect("diff view");
        assert!(!view.summary.empty, "删了权重不该报完全一致");
        assert_eq!(view.summary.removed_values, 1);
        assert_eq!(view.summary.added_values, 0);
    }

    #[test]
    fn weight_changes_are_reported_outside_the_graph_including_pure_value_edits() {
        let base: Vec<f32> = (0..9).map(|n| n as f32).collect();
        let mut edited = base.clone();
        edited[0] = -1.0;
        let view = weight_diff(model_bytes_with_weights(&base, &edited));
        assert_eq!(view.weights.len(), 1);
        let changed = &view.weights[0];
        assert_eq!(changed.name, "w");
        assert_eq!(changed.status, DiffStatus::Changed);
        assert_eq!(
            changed
                .left
                .as_ref()
                .and_then(|t| t.preview.as_ref())
                .unwrap()[0],
            "0"
        );
        assert_eq!(
            changed
                .right
                .as_ref()
                .and_then(|t| t.preview.as_ref())
                .unwrap()[0],
            "-1"
        );
        assert_eq!(
            changed
                .consumers
                .iter()
                .map(|c| c.node_id.as_str())
                .collect::<Vec<_>>(),
            vec!["n0"]
        );
        for side in [&view.left, &view.right] {
            assert!(side.nodes.iter().all(|n| n.kind != NodeKind::Initializer));
            let conv = side
                .nodes
                .iter()
                .find(|n| n.id == "n0")
                .expect("matching Conv");
            assert_eq!(conv.chips.first().map(|c| c.0.as_str()), Some("W"));
            assert_eq!(conv.weight_status, vec![DiffStatus::Changed]);
        }
        assert!(!view.summary.empty);
        assert_eq!(
            (
                view.summary.changed,
                view.summary.added,
                view.summary.removed
            ),
            (0, 0, 0)
        );
        assert!(view.changes.is_empty());
    }

    #[test]
    fn diff_weight_chips_keep_the_single_view_slot_names_and_mark_only_changed_rows() {
        let base: Vec<f32> = (0..9).map(|n| n as f32).collect();
        let (left_bytes, right_bytes) = model_bytes_with_weights(&base, &base);
        let lm = Model::from_bytes(left_bytes).expect("decode left");
        let lg = Graph::from_model(&lm).expect("left ir");
        let rm = Model::from_bytes(right_bytes).expect("decode right");
        let rg = Graph::from_model(&rm).expect("right ir");

        // Same weights: the diff pane uses the same compact slot label as a single view, but has no
        // diff class. Colour is aligned by chip index.
        let diff = loom_diff::diff(&lg, &rg);
        let same = build_diff_view(&lm, &lg, &rm, &rg, &diff).expect("same view");
        for side in [&same.left, &same.right] {
            let conv = side.nodes.iter().find(|n| n.id == "n0").expect("Conv");
            assert_eq!(conv.chips.first().map(|c| c.0.as_str()), Some("W"));
            assert_eq!(conv.weight_status, vec![DiffStatus::Same]);
        }
        assert!(same.weights.is_empty());

        // Change only the weight value: the displayed label stays compact,
        // while the value report and the chip colour both mark it changed.
        let mut edited = base.clone();
        edited[0] = -1.0;
        let view = weight_diff(model_bytes_with_weights(&base, &edited));
        for side in [&view.left, &view.right] {
            let conv = side.nodes.iter().find(|n| n.id == "n0").expect("Conv");
            assert_eq!(conv.chips.first().map(|c| c.0.as_str()), Some("W"));
            assert_eq!(conv.weight_status, vec![DiffStatus::Changed]);
        }
    }

    /// 同名但类型不同（这里是输入 shape 不同）必须报成差异。
    ///
    /// 真实翻车案例：`abs_0d_input.onnx`（float32[]）对 `abs_0d_lostdim.onnx`
    /// （float32）—— 算子完全一样，只有输入形状不同。此时 `Diff` 的算子层
    /// 全绿，如果这里也判空，界面就会显示「两张图结构完全一致」，而两侧
    /// 面板明明一个写 `float32[]` 一个写 `float32`，自相矛盾。
    #[test]
    fn same_name_different_type_is_a_diff() {
        let left_model =
            Model::from_bytes(model_bytes_with_shape(false, &[], &[1, 3, 8, 8])).expect("left");
        let right_model =
            Model::from_bytes(model_bytes_with_shape(false, &[], &[3, 8, 8])).expect("right");
        let left_graph = Graph::from_model(&left_model).expect("left ir");
        let right_graph = Graph::from_model(&right_model).expect("right ir");
        let diff = loom_diff::diff(&left_graph, &right_graph);

        // 前提：算子层确实没差异。用 `counts()` 而不是 `is_empty()` —— 后者
        // 把值层差异也算进去，这里要单独确认"算子全绿、差异只在值上"。
        let counts = diff.counts();
        assert_eq!(
            counts.changed + counts.added + counts.removed,
            0,
            "算子节点应当完全一致"
        );
        // 输入 `x` 名字相同但形状不同，必须被报出来（左右都有、且都带类型）。
        assert_eq!(diff.inputs.len(), 1, "同名不同类型应报一条值变化");
        assert_eq!(diff.inputs[0].name, "x");
        assert!(diff.inputs[0].left.is_some() && diff.inputs[0].right.is_some());

        let view = build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
            .expect("diff view");
        assert!(!view.summary.empty, "同名不同类型不能报「完全一致」");
        assert_eq!(view.summary.inputs.len(), 1);
        assert_eq!(
            view.summary.inputs[0].left.as_deref(),
            Some("float32[1, 3, 8, 8]")
        );
        assert_eq!(
            view.summary.inputs[0].right.as_deref(),
            Some("float32[3, 8, 8]")
        );
    }

    #[test]
    fn identical_models_produce_empty_diff() {
        let left_model = Model::from_bytes(model_bytes(false)).expect("left");
        let right_model = Model::from_bytes(model_bytes(false)).expect("right");
        let left_graph = Graph::from_model(&left_model).expect("left ir");
        let right_graph = Graph::from_model(&right_model).expect("right ir");
        let diff = loom_diff::diff(&left_graph, &right_graph);

        let view = build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
            .expect("diff view");

        assert!(view.summary.empty);
        assert_eq!(view.summary.added, 0);
        assert_eq!(view.summary.removed, 0);
        assert_eq!(view.summary.changed, 0);
        assert!(view.changes.is_empty());
        assert!(view.summary.meta_notes.is_empty());

        // 两侧的 id 集合必须一致，否则 layoutUnion 会画出错位。
        let left_ids: HashSet<&str> = view.left.nodes.iter().map(|n| n.id.as_str()).collect();
        let right_ids: HashSet<&str> = view.right.nodes.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(left_ids, right_ids);
    }

    fn compare_fixture(
        inputs: &[(&str, &[i64])],
        nodes: Vec<DynamicMessage>,
        weights: Vec<DynamicMessage>,
    ) -> Model {
        let mut graph = DynamicMessage::new(loom_onnx::descriptor::graph_descriptor());
        set_list(
            &mut graph,
            "input",
            inputs
                .iter()
                .map(|(name, dims)| value_info(name, dims))
                .collect(),
        );
        set_list(&mut graph, "output", vec![value_info("y", &[1])]);
        set_list(&mut graph, "node", nodes);
        set_list(&mut graph, "initializer", weights);
        let mut model = DynamicMessage::new(loom_onnx::descriptor::model_descriptor());
        model.set_field_by_name("ir_version", ProtoValue::I64(8));
        set_default_opset(&mut model, 17);
        model.set_field_by_name("graph", ProtoValue::Message(graph));
        Model::from_bytes(model.encode_to_vec()).unwrap()
    }

    fn compare_models(left: &Model, right: &Model) -> DiffView {
        let lg = Graph::from_model(left).unwrap();
        let rg = Graph::from_model(right).unwrap();
        assert!(lg.issues.is_empty() && rg.issues.is_empty());
        let diff = loom_diff::diff(&lg, &rg);
        build_diff_view(left, &lg, right, &rg, &diff).unwrap()
    }

    #[test]
    fn swapping_graph_input_operands_marks_the_consumer_and_both_routes() {
        let make = |operands: &[&str]| {
            compare_fixture(
                &[("a", &[1]), ("b", &[1])],
                vec![node("Sub", operands, &["y"])],
                vec![],
            )
        };
        let view = compare_models(&make(&["a", "b"]), &make(&["b", "a"]));
        assert!(!view.summary.empty);
        assert_eq!(view.summary.changed, 1);
        assert_eq!(view.changes[0].inputs.len(), 2);
        assert_eq!(
            view.changes[0].inputs[0].left,
            Some(ValueSourceView::GraphInput { name: "a".into() })
        );
        assert_eq!(
            view.changes[0].inputs[0].right,
            Some(ValueSourceView::GraphInput { name: "b".into() })
        );
        for side in [&view.left, &view.right] {
            assert_eq!(
                side.edges
                    .iter()
                    .filter(|edge| edge.status == DiffStatus::Changed)
                    .count(),
                2
            );
        }
    }

    #[test]
    fn changing_one_split_connection_reports_the_original_slot_on_the_merged_route() {
        let make = |names: &[&str], last: &str| {
            compare_fixture(
                &[("x", &[2])],
                vec![
                    node("Split", &["x"], names),
                    node("Sub", &[names[0], last], &["y"]),
                ],
                vec![],
            )
        };
        let left = make(&["a", "b"], "b");
        let view = compare_models(&left, &make(&["c", "d"], "c"));
        assert!(!view.summary.empty);
        let inputs = &view.changes[0].inputs;
        assert_eq!(inputs.len(), 1);
        assert_eq!(inputs[0].slot, 1);
        assert!(matches!(
            inputs[0].left,
            Some(ValueSourceView::Produced {
                output_slot: Some(1),
                ..
            })
        ));
        assert!(matches!(
            inputs[0].right,
            Some(ValueSourceView::Produced {
                output_slot: Some(0),
                ..
            })
        ));
        for side in [&view.left, &view.right] {
            let edges: Vec<_> = side
                .edges
                .iter()
                .filter(|edge| edge.from == "n0" && edge.to == "n1")
                .collect();
            assert_eq!(edges.len(), 1);
            assert_eq!(edges[0].status, DiffStatus::Changed);
        }
        // Renaming temporary tensors alone doesn't change the connection.
        assert!(compare_models(&left, &make(&["c", "d"], "d")).summary.empty);
    }

    #[test]
    fn rebinding_an_input_to_an_existing_weight_is_a_connection_change() {
        let make = |name| {
            compare_fixture(
                &[("x", &[1])],
                vec![node("Sub", &["x", name], &["y"])],
                vec![scalar_weight("a", 1.0), scalar_weight("b", 2.0)],
            )
        };
        let view = compare_models(&make("a"), &make("b"));
        assert!(!view.summary.empty);
        assert!(view.weights.is_empty(), "neither weight's data changed");
        assert_eq!(view.changes[0].inputs[0].slot, 1);
    }

    #[test]
    fn reordering_same_op_branches_preserves_connections_to_named_inputs() {
        let make = |reverse| {
            let mut nodes = vec![node("Relu", &["x"], &["a"]), node("Relu", &["z"], &["b"])];
            if reverse {
                nodes.reverse();
            }
            nodes.push(node("Sub", &["a", "b"], &["y"]));
            compare_fixture(&[("x", &[1]), ("z", &[1])], nodes, vec![])
        };
        let view = compare_models(&make(false), &make(true));
        assert!(view.summary.empty);
    }

    #[test]
    fn graph_output_rewired_to_a_different_slot_is_reported_even_with_the_same_type() {
        let make = |outputs: &[&str]| {
            compare_fixture(&[("x", &[2])], vec![node("Split", &["x"], outputs)], vec![])
        };
        let view = compare_models(&make(&["y", "rest"]), &make(&["rest", "y"]));
        assert!(!view.summary.empty);
        assert_eq!(view.summary.changed, 0);
        assert_eq!(view.summary.outputs.len(), 1);
        assert!(view.summary.outputs[0].source.is_some());
        for side in [&view.left, &view.right] {
            let output = side.edges.iter().find(|edge| edge.to == "out:y").unwrap();
            assert_eq!(output.status, DiffStatus::Changed);
        }
    }

    #[test]
    fn unreadable_weights_prevent_an_empty_summary_without_highlighting_weight_chips() {
        let mut external = weight("w", &[1]);
        external.set_field_by_name("data_location", ProtoValue::EnumNumber(1));
        let mut location = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::STRING_STRING_ENTRY,
        ));
        location.set_field_by_name("key", ProtoValue::String("location".into()));
        location.set_field_by_name("value", ProtoValue::String("weights.bin".into()));
        set_list(&mut external, "external_data", vec![location]);
        let model = compare_fixture(
            &[("x", &[1])],
            vec![node("Sub", &["x", "w"], &["y"])],
            vec![external],
        );
        let view = compare_models(&model, &model);
        assert!(!view.summary.empty);
        assert_eq!(view.summary.changed, 0);
        assert_eq!(view.weights.len(), 1);
        assert_eq!(view.weights[0].verification, WeightVerification::Unverified);
        assert_eq!(
            node_by_id(&view.left, "n0").weight_status,
            [DiffStatus::Same]
        );
    }

    #[test]
    fn invalid_graphs_do_not_receive_an_empty_summary() {
        let model = compare_fixture(&[("x", &[1])], vec![node("Relu", &["x"], &["h"])], vec![]);
        let graph = Graph::from_model(&model).unwrap();
        let diff = loom_diff::diff(&graph, &graph);
        let view = build_diff_view(&model, &graph, &model, &graph, &diff).unwrap();
        assert!(!view.summary.empty);
        assert_eq!(view.summary.graph_issues, 2);
        assert_eq!(view.summary.changed, 0);
    }

    /// `metadata_props` 是放模型版本这类信息的标准位置，必须进 `meta_notes`。
    #[test]
    fn metadata_props_differences_become_meta_notes() {
        let make = |metadata: &[(&str, &str)]| {
            let left_model = Model::from_bytes(model_bytes_with(false, metadata)).expect("left");
            let right_model = Model::from_bytes(model_bytes_with(false, &[])).expect("right");
            let left_graph = Graph::from_model(&left_model).expect("left ir");
            let right_graph = Graph::from_model(&right_model).expect("right ir");
            let diff = loom_diff::diff(&left_graph, &right_graph);
            build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
                .expect("diff view")
                .summary
        };

        // 只在左侧存在。
        let summary = make(&[("model_version_tag", "v1.2.3")]);
        assert!(
            !summary.empty,
            "metadata-only changes must appear in the overview"
        );
        assert_eq!(summary.changed, 0);
        let notes = summary.meta_notes;
        assert!(
            notes
                .iter()
                .any(|note| note.kind == MetaNoteKind::MetadataProps
                    && note.name.as_deref() == Some("model_version_tag")
                    && note.left.as_deref() == Some("v1.2.3")
                    && note.right.is_none()),
            "{notes:?}"
        );

        // 两侧都有但值不同。
        let left_model =
            Model::from_bytes(model_bytes_with(false, &[("model_version_tag", "v1.2.3")]))
                .expect("left");
        let right_model =
            Model::from_bytes(model_bytes_with(false, &[("model_version_tag", "v1.2.4")]))
                .expect("right");
        let left_graph = Graph::from_model(&left_model).expect("left ir");
        let right_graph = Graph::from_model(&right_model).expect("right ir");
        let diff = loom_diff::diff(&left_graph, &right_graph);
        let notes = build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
            .expect("diff view")
            .summary
            .meta_notes;
        assert!(
            notes
                .iter()
                .any(|note| note.kind == MetaNoteKind::MetadataProps
                    && note.name.as_deref() == Some("model_version_tag")
                    && note.left.as_deref() == Some("v1.2.3")
                    && note.right.as_deref() == Some("v1.2.4")),
            "{notes:?}"
        );

        // 顺序不同但内容相同 → 不算差异（metadata 无序）。
        let left_model =
            Model::from_bytes(model_bytes_with(false, &[("a", "1"), ("b", "2")])).expect("left");
        let right_model =
            Model::from_bytes(model_bytes_with(false, &[("b", "2"), ("a", "1")])).expect("right");
        let left_graph = Graph::from_model(&left_model).expect("left ir");
        let right_graph = Graph::from_model(&right_model).expect("right ir");
        let diff = loom_diff::diff(&left_graph, &right_graph);
        let notes = build_diff_view(&left_model, &left_graph, &right_model, &right_graph, &diff)
            .expect("diff view")
            .summary
            .meta_notes;
        assert!(notes.is_empty(), "{notes:?}");
    }

    #[test]
    fn attribute_kinds_cover_every_variant() {
        // 只要有一个变体漏了 match，这里就有编译错误——这个测试的断言是次要的。
        assert_eq!(attribute_kind(&AttributeValue::Float(1.0)), "float");
        assert_eq!(attribute_kind(&AttributeValue::Int(1)), "int");
        assert_eq!(
            attribute_kind(&AttributeValue::String("a".into())),
            "string"
        );
        assert_eq!(attribute_kind(&AttributeValue::Subgraph(0)), "subgraph");
        assert_eq!(
            attribute_kind(&AttributeValue::Unknown { raw_type: 99 }),
            "unknown"
        );
    }
}
