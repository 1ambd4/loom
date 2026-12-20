//! 两张图的结构化差异。
//!
//! # 配对策略
//!
//! 1. 完全相同的节点签名（含输入子树）先配。
//! 2. 若算子、节点名和有序的输入输出张量名在两边唯一对应，用它们确定配对。
//! 3. 同算子、同属性的节点，反复用已经确定的**生产者和消费者配对**
//!    消除歧义。候选可能被换序或拆分，所以按整组选一一对应，
//!    而不是让每个节点抢占右侧第一个同类型节点。
//! 4. 仍未配上的节点，如果已经通过唯一或占优的拓扑关系确定为同一个节点，
//!    再按同算子配对并报告属性或输入的修改；缺少拓扑证据的同型候选
//!    留在两边，分别作为删除和新增。
//!
//! # 为什么用签名而不是图编辑距离
//!
//! 图编辑距离的精确解是 NP-hard，近似解在几千节点的图上也不便宜，
//! 而且难以解释。签名分级匹配是线性的，而且每一级都能说清楚"为什么配上了"。
//!
//! # 配对必须**唯一**
//!
//! 同一对 (左, 右) 只能出现一次，否则前端会画出两条重复的连线。
//! 用 `BTreeSet` 记录已用的右侧节点保证这点。

use std::collections::{BTreeMap, BTreeSet};

use loom_ir::{AttributeValue, Graph, Node, NodeId, ValueId};

use crate::defaults::is_explicit_default;
use crate::signature::{classify, NodeSignatures, ValueKind};

/// 哪一侧。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Side {
    /// 左侧（基准）。
    Left,
    /// 右侧（对比）。
    Right,
}

impl Side {
    /// 用于展示的名字。
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Right => "right",
        }
    }
}

/// 一个节点的配对结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodePair {
    /// 左侧节点。
    pub left: NodeId,
    /// 右侧节点。
    pub right: NodeId,
    /// 怎么配上的。
    pub method: MatchMethod,
    /// 配对后的状态。
    pub status: NodeStatus,
}

/// 配对方式，也是"为什么这两个节点被认为是同一个"的解释。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum MatchMethod {
    /// 两边的图输入/输出配对。
    Anchor,
    /// deep 签名相同（输入子树完全同构）。
    Exact,
    /// 同算子、节点名和有序的输入输出张量名在两边唯一对应。
    Named,
    /// local 签名相同（算子与属性相同，但拓扑变了）。
    Local,
    /// 兜底：同算子类型。
    OpType,
}

impl MatchMethod {
    /// 用于展示的名字。
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Anchor => "anchor",
            Self::Exact => "exact",
            Self::Named => "named",
            Self::Local => "local",
            Self::OpType => "op",
        }
    }
}

/// 配对后节点的差异状态。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NodeStatus {
    /// 两边都有，配对后未发现节点变化。
    Same,
    /// 两边都有，但算子、属性或连接变了。
    Changed(NodeChange),
    /// 只在左侧。
    Removed,
    /// 只在右侧。
    Added,
}

impl NodeStatus {
    /// 用于展示的名字。
    #[must_use]
    pub fn label(&self) -> &'static str {
        match self {
            Self::Same => "same",
            Self::Changed(_) => "changed",
            Self::Removed => "removed",
            Self::Added => "added",
        }
    }
}

/// 配对节点之间具体变在哪儿。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NodeChange {
    /// 算子类型是否变了（只有锚点配对才可能）。
    pub op_type: bool,
    /// 属性变化。
    pub attributes: Vec<AttributeChange>,
    /// 输入槽位数量是否变了。
    pub input_count: bool,
    /// 输出数量是否变了。
    pub output_count: bool,
    /// 有变化的输入槽位，按原始槽位号排序。
    pub inputs: Vec<InputChange>,
}

impl NodeChange {
    /// 是否什么都没变。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        !self.op_type
            && self.attributes.is_empty()
            && !self.input_count
            && !self.output_count
            && self.inputs.is_empty()
    }
}

/// 一个输入槽位的变化。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InputChange {
    /// 消费者输入槽位（从 0 开始）。
    pub slot: u32,
    /// 左侧来源值。
    pub left: Option<ValueId>,
    /// 右侧来源值。
    pub right: Option<ValueId>,
}

/// 属性变化。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttributeChange {
    /// 属性名。
    pub name: String,
    /// 左侧展示值。
    pub left: Option<String>,
    /// 右侧展示值。
    pub right: Option<String>,
}

/// 两个值之间的变化。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValueChange {
    /// 值的名字（优先用图上的真实名字）。
    pub name: String,
    /// 左侧的值。
    pub left: Option<ValueId>,
    /// 右侧的值。
    pub right: Option<ValueId>,
    /// 同名图输出改接到了另一个来源。
    pub source_changed: bool,
}

/// 整张图的差异。
#[derive(Debug, Clone)]
pub struct Diff {
    /// 配上的节点。
    pub pairs: Vec<NodePair>,
    /// 左侧独有的节点。
    pub removed: Vec<NodeId>,
    /// 右侧独有的节点。
    pub added: Vec<NodeId>,
    /// 左侧节点到配对信息的索引。
    pub left_index: BTreeMap<NodeId, usize>,
    /// 右侧节点到配对信息的索引。
    pub right_index: BTreeMap<NodeId, usize>,
    /// 图输入的变化。
    pub inputs: Vec<ValueChange>,
    /// 图输出的变化。
    pub outputs: Vec<ValueChange>,
}

impl Diff {
    /// 统计各状态的节点数。
    #[must_use]
    pub fn counts(&self) -> DiffCounts {
        let mut counts = DiffCounts {
            same: 0,
            changed: 0,
            removed: self.removed.len(),
            added: self.added.len(),
        };
        for pair in &self.pairs {
            match pair.status {
                NodeStatus::Same => counts.same += 1,
                NodeStatus::Changed(_) => counts.changed += 1,
                NodeStatus::Removed => counts.removed += 1,
                NodeStatus::Added => counts.added += 1,
            }
        }
        counts
    }

    /// 这是否一次"没有结构性差异"的比较。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        let counts = self.counts();
        counts.changed == 0
            && counts.removed == 0
            && counts.added == 0
            && self.inputs.is_empty()
            && self.outputs.is_empty()
    }
}

/// 各状态的计数。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DiffCounts {
    /// 相同。
    pub same: usize,
    /// 变了。
    pub changed: usize,
    /// 左侧独有。
    pub removed: usize,
    /// 右侧独有。
    pub added: usize,
}

/// 比较两张图。
///
/// 一一对应是核心约束：只有两个节点都被证明是对方的对应节点时才配对。
/// 拓扑只在候选组内部作比较，不把右侧的候选和左侧的无关节点配对。
#[must_use]
pub fn diff(left: &Graph, right: &Graph) -> Diff {
    // Only elide defaults supported by the schemas on both sides.
    let default_opset = left.onnx_opset.zip(right.onnx_opset).map(|(l, r)| l.min(r));
    let left_signatures = NodeSignatures::compute_with_defaults(left, default_opset);
    let right_signatures = NodeSignatures::compute_with_defaults(right, default_opset);

    let mut matching = Matching::default();

    // 先固定唯一的深层签名，再用已配对的邻居区分同构分支。
    let deep = candidate_groups(&left_signatures.deep, &right_signatures.deep);
    for group in deep.values() {
        if let ([li], [ri]) = (&group.left[..], &group.right[..]) {
            matching.add(*li, *ri, MatchMethod::Exact);
        }
    }
    let duplicates: Vec<_> = deep
        .values()
        .filter(|g| g.left.len() > 1 && g.right.len() > 1)
        .collect();
    while matching.match_groups(left, right, duplicates.iter().copied(), MatchMethod::Exact) {}

    // An optimizer can change producers and consumers while keeping the node's
    // identity and ports. Prefer that evidence over arbitrary declaration order.
    let named = candidate_groups(
        left.nodes.iter().map(|node| named_ports(left, node)),
        right.nodes.iter().map(|node| named_ports(right, node)),
    );
    for (key, group) in named {
        let (Some(_), [li], [ri]) = (key, &group.left[..], &group.right[..]) else {
            continue;
        };
        if !matching.partners.contains_key(&NodeId(*li as u32)) && !matching.used_right.contains(ri)
        {
            matching.add(*li, *ri, MatchMethod::Named);
        }
    }

    // 完全对称且数量一致的剩余分支按原图顺序配对。
    for group in deep.values().filter(|g| g.left.len() > 1) {
        let remaining = matching.remaining(group);
        if remaining.left.len() == remaining.right.len() {
            for (li, ri) in remaining.left.into_iter().zip(remaining.right) {
                matching.add(li, ri, MatchMethod::Exact);
            }
        }
    }

    // 局部签名忽略上游来源。最后对属性或输入数发生变化的同类算子再匹配一次。
    let local = candidate_groups(&left_signatures.local, &right_signatures.local);
    while matching.match_groups(left, right, local.values(), MatchMethod::Local) {}
    fn op(node: &Node) -> (&str, &str) {
        (&node.domain, &node.op_type)
    }
    let by_op = candidate_groups(left.nodes.iter().map(op), right.nodes.iter().map(op));
    matching.match_groups(left, right, by_op.values(), MatchMethod::OpType);

    let Matching {
        mut pairs,
        partners,
        used_right,
    } = matching;
    for pair in &mut pairs {
        let change = compare_nodes(left, right, pair, &partners, default_opset);
        pair.status = if change.is_empty() {
            NodeStatus::Same
        } else {
            NodeStatus::Changed(change)
        };
    }
    pairs.sort_by_key(|pair| (pair.left, pair.right));
    let removed: Vec<NodeId> = (0..left.nodes.len())
        .filter(|i| !partners.contains_key(&NodeId(*i as u32)))
        .map(|i| NodeId(i as u32))
        .collect();
    let added: Vec<NodeId> = (0..right.nodes.len())
        .filter(|i| !used_right.contains(i))
        .map(|i| NodeId(i as u32))
        .collect();
    let inputs = diff_values(left, right, &partners, true);
    let outputs = diff_values(left, right, &partners, false);
    let mut left_index = BTreeMap::new();
    let mut right_index = BTreeMap::new();
    for (index, pair) in pairs.iter().enumerate() {
        left_index.insert(pair.left, index);
        right_index.insert(pair.right, index);
    }
    Diff {
        pairs,
        removed,
        added,
        left_index,
        right_index,
        inputs,
        outputs,
    }
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct NamedPorts<'a> {
    domain: &'a str,
    op_type: &'a str,
    overload: &'a str,
    name: &'a str,
    inputs: Vec<Option<&'a str>>,
    outputs: Vec<&'a str>,
}

fn named_ports<'a>(graph: &'a Graph, node: &'a Node) -> Option<NamedPorts<'a>> {
    if node.name.is_empty() || node.outputs.is_empty() {
        return None;
    }
    let name = |id| {
        graph
            .value(id)
            .map(|v| v.name.as_str())
            .filter(|s| !s.is_empty())
    };
    Some(NamedPorts {
        domain: &node.domain,
        op_type: &node.op_type,
        overload: &node.overload,
        name: &node.name,
        inputs: node
            .inputs
            .iter()
            .map(|slot| match slot {
                Some(id) => name(*id).map(Some),
                None => Some(None),
            })
            .collect::<Option<_>>()?,
        outputs: node
            .outputs
            .iter()
            .map(|id| name(*id))
            .collect::<Option<_>>()?,
    })
}

#[derive(Default)]
struct Candidates {
    left: Vec<usize>,
    right: Vec<usize>,
}

// 按键排序保证每轮使用已确认邻居的顺序稳定。组内保留原图顺序。
fn candidate_groups<K: Ord>(
    left: impl IntoIterator<Item = K>,
    right: impl IntoIterator<Item = K>,
) -> BTreeMap<K, Candidates> {
    let mut groups = BTreeMap::<K, Candidates>::new();
    for (i, key) in left.into_iter().enumerate() {
        groups.entry(key).or_default().left.push(i);
    }
    for (i, key) in right.into_iter().enumerate() {
        if let Some(group) = groups.get_mut(&key) {
            group.right.push(i);
        }
    }
    groups.retain(|_, group| !group.right.is_empty());
    groups
}

#[derive(Default)]
struct Matching {
    pairs: Vec<NodePair>,
    partners: BTreeMap<NodeId, NodeId>,
    used_right: BTreeSet<usize>,
}

impl Matching {
    fn add(&mut self, li: usize, ri: usize, method: MatchMethod) {
        let (left, right) = (NodeId(li as u32), NodeId(ri as u32));
        self.partners.insert(left, right);
        self.used_right.insert(ri);
        self.pairs.push(NodePair {
            left,
            right,
            method,
            status: NodeStatus::Same,
        });
    }

    fn remaining(&self, group: &Candidates) -> Candidates {
        Candidates {
            left: group
                .left
                .iter()
                .copied()
                .filter(|&i| !self.partners.contains_key(&NodeId(i as u32)))
                .collect(),
            right: group
                .right
                .iter()
                .copied()
                .filter(|i| !self.used_right.contains(i))
                .collect(),
        }
    }

    fn match_groups<'a>(
        &mut self,
        left: &Graph,
        right: &Graph,
        groups: impl Iterator<Item = &'a Candidates>,
        method: MatchMethod,
    ) -> bool {
        let before = self.pairs.len();
        for group in groups {
            let available = self.remaining(group);
            // 同组所有候选用同一份配对状态评分，避免遍历顺序影响平局。
            let matches = mutual_best(&available, |li, ri| {
                self.topology_score(left, right, &left.nodes[li], &right.nodes[ri])
            });
            for (li, ri) in matches {
                self.add(li, ri, method);
            }
        }
        self.pairs.len() > before
    }

    fn neighbor_score(
        &self,
        left: NodeId,
        right: NodeId,
        matched: isize,
        conflict: isize,
    ) -> isize {
        match self.partners.get(&left) {
            Some(&partner) if partner == right => matched,
            Some(_) => conflict,
            None if self.used_right.contains(&(right.0 as usize)) => conflict,
            None => 0,
        }
    }

    fn topology_score(&self, left: &Graph, right: &Graph, ln: &Node, rn: &Node) -> isize {
        use loom_ir::ValueTypeKind::Unknown;
        let mut score = 0;
        for slot in 0..ln.inputs.len().max(rn.inputs.len()) {
            let lv = ln
                .inputs
                .get(slot)
                .copied()
                .flatten()
                .and_then(|id| left.value(id));
            let rv = rn
                .inputs
                .get(slot)
                .copied()
                .flatten()
                .and_then(|id| right.value(id));
            if let (Some(l), Some(r)) = (lv, rv) {
                if !matches!(l.ty.kind, Unknown) && !matches!(r.ty.kind, Unknown) {
                    score += if l.ty == r.ty { 4 } else { -1 };
                }
                // Same-shaped inputs and weights still identify distinct branches.
                if l.name == r.name
                    && ((l.is_graph_input() && r.is_graph_input())
                        || (l.is_initializer() && r.is_initializer()))
                {
                    score += 12;
                }
            }
            score += match (lv.and_then(|v| v.producer), rv.and_then(|v| v.producer)) {
                (Some(l), Some(r)) => {
                    self.neighbor_score(l, r, 170, -70)
                        + if lv.and_then(|v| v.producer_slot) == rv.and_then(|v| v.producer_slot) {
                            8
                        } else {
                            0
                        }
                }
                (None, None) => 0,
                _ => -25,
            };
        }

        for (lv, rv) in ln.outputs.iter().zip(&rn.outputs) {
            let (Some(lv), Some(rv)) = (left.value(*lv), right.value(*rv)) else {
                continue;
            };
            for &lc in &lv.consumers {
                for &rc in &rv.consumers {
                    score += self.neighbor_score(lc, rc, 130, -80);
                }
            }
        }
        score
    }
}

/// 只记录每行、每列的唯一最高分。并列时清空候选，直到出现更高分。
#[derive(Clone, Copy, Default)]
struct Best {
    score: Option<isize>,
    index: Option<usize>,
}

impl Best {
    fn consider(&mut self, index: usize, score: isize) {
        match self.score {
            Some(best) if score < best => {}
            Some(best) if score == best => self.index = None,
            _ => {
                self.score = Some(score);
                self.index = Some(index);
            }
        }
    }
}

fn mutual_best(group: &Candidates, score: impl Fn(usize, usize) -> isize) -> Vec<(usize, usize)> {
    let mut rows = vec![Best::default(); group.left.len()];
    let mut columns = vec![Best::default(); group.right.len()];
    for (i, &li) in group.left.iter().enumerate() {
        for (j, &ri) in group.right.iter().enumerate() {
            let value = score(li, ri);
            rows[i].consider(j, value);
            columns[j].consider(i, value);
        }
    }
    rows.iter()
        .enumerate()
        .filter_map(|(i, row)| {
            let j = row.index?;
            (columns[j].index == Some(i)).then_some((group.left[i], group.right[j]))
        })
        .collect()
}

#[cfg(test)]
mod topology_tests {
    use super::*;
    use std::collections::HashMap;

    /// Small real IR graphs assembled through the normal builder API. No ONNX
    /// binary or initializer payload is needed to exercise graph topology.
    /// Each node spec is `Op:input1:input2`; the second tuple field names its
    /// output wire. Named wires are shared by the nodes that reference them.
    fn graph(nodes: &[(&str, &str)]) -> Graph {
        let mut graph = Graph {
            name: "g".into(),
            onnx_opset: None,
            nodes: Vec::new(),
            values: Vec::new(),
            edges: Vec::new(),
            subgraphs: Vec::new(),
            doc_string: String::new(),
            metadata: Vec::new(),
            issues: Vec::new(),
            scope: loom_ir::GraphScope::TopLevel,
            outer_scope_refs: Vec::new(),
        };
        let mut values: HashMap<String, ValueId> = HashMap::new();
        for (i, (spec, output_name)) in nodes.iter().enumerate() {
            let parts: Vec<_> = spec.split(':').collect();
            let op = parts[0];
            let mut inputs = Vec::new();
            for input in parts.iter().skip(1) {
                let id = *values.entry((*input).to_string()).or_insert_with(|| {
                    let id = ValueId(graph.values.len() as u32);
                    graph.values.push(loom_ir::Value {
                        id,
                        name: (*input).to_string(),
                        ty: loom_ir::ValueType::unknown(),
                        roles: Vec::new(),
                        initializer: None,
                        producer: None,
                        producer_slot: None,
                        consumers: Vec::new(),
                    });
                    id
                });
                inputs.push(Some(id));
            }
            let output = ValueId(graph.values.len() as u32);
            graph.values.push(loom_ir::Value {
                id: output,
                name: (*output_name).to_string(),
                ty: loom_ir::ValueType::unknown(),
                roles: vec![loom_ir::ValueRole::NodeOutput],
                initializer: None,
                producer: Some(NodeId(i as u32)),
                producer_slot: Some(0),
                consumers: Vec::new(),
            });
            values.insert((*output_name).to_string(), output);
            graph.nodes.push(Node {
                id: NodeId(i as u32),
                index: i as u32,
                domain: "ai.onnx".into(),
                op_type: op.into(),
                name: format!("{op}_{i}"),
                overload: String::new(),
                inputs,
                outputs: vec![output],
                attributes: Vec::new(),
                doc_string: String::new(),
                metadata: Vec::new(),
                subgraph_attrs: Vec::new(),
            });
        }
        for node in &graph.nodes {
            for input in node.inputs.iter().flatten() {
                graph.values[input.0 as usize].consumers.push(node.id);
                graph.edges.push(loom_ir::Edge {
                    value: *input,
                    node: node.id,
                    input_index: 0,
                });
            }
        }
        graph
    }

    fn assert_unique(d: &Diff, left: &Graph, right: &Graph) {
        let ls: BTreeSet<_> = d.pairs.iter().map(|p| p.left).collect();
        let rs: BTreeSet<_> = d.pairs.iter().map(|p| p.right).collect();
        assert_eq!(ls.len(), d.pairs.len());
        assert_eq!(rs.len(), d.pairs.len());
        assert_eq!(ls.len() + d.removed.len(), left.nodes.len());
        assert_eq!(rs.len() + d.added.len(), right.nodes.len());
    }

    #[test]
    fn ties_are_skipped_unless_a_better_candidate_appears() {
        let group = Candidates {
            left: vec![0, 1, 2],
            right: vec![0, 1, 2],
        };
        let scores = [[2, 2, 3], [1, 1, 0], [2, 0, 1]];
        assert_eq!(mutual_best(&group, |i, j| scores[i][j]), [(0, 2)]);
    }

    #[test]
    fn cyclic_inputs_terminate() {
        let mut cyclic = graph(&[("A:x", "a"), ("B:a", "b")]);
        cyclic.nodes[0].inputs[0] = Some(cyclic.nodes[1].outputs[0]);
        assert!(diff(&cyclic, &cyclic).is_empty());
    }

    #[test]
    fn differing_input_counts_are_a_change_in_either_direction() {
        let one = graph(&[("Concat:x", "out")]);
        let two = graph(&[("Concat:x:y", "out")]);
        for (left, right) in [(&one, &two), (&two, &one)] {
            let result = diff(left, right);
            assert_unique(&result, left, right);
            assert_eq!(result.pairs.len(), 1);
            assert!(matches!(&result.pairs[0].status, NodeStatus::Changed(c) if c.input_count));
        }
    }

    #[test]
    fn identical_graph_is_all_same() {
        let l = graph(&[("Reshape:x", "a"), ("Relu:a", "b"), ("Add:b:c", "c")]);
        let d = diff(&l, &l);
        assert_unique(&d, &l, &l);
        assert!(d.is_empty());
    }

    #[test]
    fn same_op_uses_producer_not_position() {
        let l = graph(&[
            ("Input", "p"),
            ("Input", "q"),
            ("Reshape:p", "a"),
            ("Reshape:q", "b"),
            ("Add:a", "out"),
        ]);
        let r = graph(&[
            ("Input", "p"),
            ("Input", "q"),
            ("Reshape:q", "b"),
            ("Reshape:p", "a"),
            ("Add:a", "out"),
        ]);
        let d = diff(&l, &r);
        assert_unique(&d, &l, &r);
        for p in &d.pairs {
            assert!(matches!(p.status, NodeStatus::Same), "{p:?}");
        }
        let add = d
            .pairs
            .iter()
            .find(|p| l.nodes[p.left.0 as usize].op_type == "Add")
            .unwrap();
        assert_eq!(r.nodes[add.right.0 as usize].op_type, "Add");
    }

    #[test]
    fn removed_duplicate_does_not_steal_another_branch() {
        let l = graph(&[
            ("Input", "p"),
            ("Input", "q"),
            ("Reshape:p", "a"),
            ("Reshape:q", "b"),
            ("Relu:a", "x"),
            ("Relu:b", "y"),
        ]);
        let r = graph(&[
            ("Input", "p"),
            ("Input", "q"),
            ("Reshape:q", "b"),
            ("Relu:b", "y"),
        ]);
        let d = diff(&l, &r);
        assert_unique(&d, &l, &r);
        assert_eq!(d.removed.len(), 2);
        assert_eq!(d.added.len(), 0);
    }

    #[test]
    fn swapping_equal_input_subtrees_uses_their_consumers() {
        // Both Reshape copies have the same local AND deep signature. Their
        // downstream consumers are what distinguish them.
        let l = graph(&[
            ("Input", "x"),
            ("Reshape:x", "a"),
            ("Reshape:x", "b"),
            ("Conv:a", "c1"),
            ("Sigmoid:b", "c2"),
        ]);
        let r = graph(&[
            ("Input", "x"),
            ("Reshape:x", "b"),
            ("Reshape:x", "a"),
            ("Conv:a", "c1"),
            ("Sigmoid:b", "c2"),
        ]);
        let d = diff(&l, &r);
        assert_unique(&d, &l, &r);
        for pair in &d.pairs {
            assert!(matches!(pair.status, NodeStatus::Same), "{pair:?}");
            let (ln, rn) = (
                &l.nodes[pair.left.0 as usize],
                &r.nodes[pair.right.0 as usize],
            );
            let lnext = ln
                .outputs
                .iter()
                .flat_map(|v| &l.value(*v).unwrap().consumers)
                .map(|n| l.nodes[n.0 as usize].op_type.clone())
                .collect::<Vec<_>>();
            let rnext = rn
                .outputs
                .iter()
                .flat_map(|v| &r.value(*v).unwrap().consumers)
                .map(|n| r.nodes[n.0 as usize].op_type.clone())
                .collect::<Vec<_>>();
            assert_eq!(lnext, rnext);
        }
    }

    #[test]
    fn deleting_a_middle_op_reports_only_the_removed_node() {
        let l = graph(&[
            ("Input", "x"),
            ("Conv:x", "h"),
            ("Relu:h", "r"),
            ("Transpose:r", "y"),
        ]);
        let r = graph(&[("Input", "x"), ("Conv:x", "h"), ("Transpose:h", "y")]);
        let d = diff(&l, &r);
        assert_unique(&d, &l, &r);
        // Transpose keeps its identity, but now reads from Conv rather than
        // Relu; that consumer input must be reported as changed.
        assert_eq!(
            d.counts(),
            DiffCounts {
                same: 2,
                changed: 1,
                removed: 1,
                added: 0
            }
        );
        let transpose = d
            .pairs
            .iter()
            .find(|p| l.nodes[p.left.0 as usize].op_type == "Transpose")
            .unwrap();
        assert!(
            matches!(transpose.status, NodeStatus::Changed(_)),
            "{transpose:?}"
        );
        for pair in &d.pairs {
            if l.nodes[pair.left.0 as usize].op_type != "Transpose" {
                assert!(matches!(pair.status, NodeStatus::Same));
            }
        }
    }

    #[test]
    fn changed_attribute_stays_a_changed_node_not_add_remove() {
        let mut l = graph(&[
            ("Input", "x"),
            ("Relu:x", "a"),
            ("Conv:a", "b"),
            ("Sigmoid:b", "y"),
        ]);
        let mut r = l.clone();
        l.nodes[0].attributes.push(loom_ir::Attribute {
            name: "axis".into(),
            value: loom_ir::AttributeValue::Int(1),
            raw_type: 0,
            doc_string: String::new(),
        });
        r.nodes[0].attributes.push(loom_ir::Attribute {
            name: "axis".into(),
            value: loom_ir::AttributeValue::Int(2),
            raw_type: 0,
            doc_string: String::new(),
        });
        let d = diff(&l, &r);
        assert_unique(&d, &l, &r);
        assert_eq!(
            d.counts(),
            DiffCounts {
                same: 3,
                changed: 1,
                removed: 0,
                added: 0
            }
        );
        let pair = d
            .pairs
            .iter()
            .find(|p| l.nodes[p.left.0 as usize].name == "Input_0")
            .unwrap();
        assert_eq!(r.nodes[pair.right.0 as usize].name, "Input_0");
        assert!(matches!(pair.status, NodeStatus::Changed(_)));
    }

    #[test]
    fn attribute_difference_after_preview_limit_is_not_hidden() {
        let mut left = graph(&[("Identity:x", "y")]);
        let mut right = left.clone();
        let mut left_values: Vec<i64> = (0..12).collect();
        let mut right_values = left_values.clone();
        right_values[10] = 999;
        let attribute = |values| loom_ir::Attribute {
            name: "axes".into(),
            value: loom_ir::AttributeValue::Ints(values),
            raw_type: 7,
            doc_string: String::new(),
        };
        left.nodes[0]
            .attributes
            .push(attribute(std::mem::take(&mut left_values)));
        right.nodes[0].attributes.push(attribute(right_values));
        assert_eq!(
            left.nodes[0].attributes[0].value.display(),
            right.nodes[0].attributes[0].value.display(),
            "the regression requires identical truncated previews"
        );

        let result = diff(&left, &right);
        assert_eq!(result.counts().changed, 1);
        assert!(matches!(
            &result.pairs[0].status,
            NodeStatus::Changed(change) if change.attributes.len() == 1
        ));
    }

    #[test]
    fn subgraph_attribute_compares_graph_content_not_slot_number() {
        let mut left = graph(&[("If:condition", "y")]);
        let mut right = left.clone();
        left.subgraphs.push(graph(&[("Relu:x", "y")]));
        right.subgraphs.push(graph(&[("Sigmoid:x", "y")]));
        let subgraph = || loom_ir::Attribute {
            name: "then_branch".into(),
            value: loom_ir::AttributeValue::Subgraph(0),
            raw_type: 5,
            doc_string: String::new(),
        };
        left.nodes[0].attributes.push(subgraph());
        right.nodes[0].attributes.push(subgraph());

        let result = diff(&left, &right);
        assert_eq!(result.counts().changed, 1);
        assert!(matches!(
            &result.pairs[0].status,
            NodeStatus::Changed(change) if change.attributes.len() == 1
        ));
    }

    #[test]
    fn removing_a_branch_keeps_the_other_duplicate_connected() {
        let l = graph(&[
            ("Input", "x"),
            ("Relu:x", "r"),
            ("Reshape:r", "a"),
            ("Reshape:r", "b"),
            ("Gemm:a", "ok"),
            ("Conv:b", "gone"),
        ]);
        let r = graph(&[
            ("Input", "x"),
            ("Relu:x", "r"),
            ("Reshape:r", "a"),
            ("Gemm:a", "ok"),
        ]);
        let d = diff(&l, &r);
        assert_unique(&d, &l, &r);
        assert_eq!(
            d.counts(),
            DiffCounts {
                same: 4,
                changed: 0,
                removed: 2,
                added: 0
            }
        );
        for pair in &d.pairs {
            assert!(matches!(pair.status, NodeStatus::Same), "{pair:?}");
        }
    }

    fn pool_defaults() -> Vec<loom_ir::Attribute> {
        [
            ("auto_pad", AttributeValue::String("NOTSET".into())),
            ("ceil_mode", AttributeValue::Int(0)),
            ("count_include_pad", AttributeValue::Int(0)),
        ]
        .into_iter()
        .map(|(name, value)| loom_ir::Attribute {
            name: name.into(),
            value,
            raw_type: 0,
            doc_string: String::new(),
        })
        .collect()
    }

    #[test]
    fn optimizer_reordering_and_fusion_keep_named_pool_nodes_paired() {
        let mut left = graph(&[
            ("Conv:x", "conv_a"),
            ("Relu:conv_a", "a"),
            ("AveragePool:a", "pool_a"),
            ("Conv:x", "conv_b"),
            ("Relu:conv_b", "b"),
            ("AveragePool:b", "pool_b"),
        ]);
        let mut right = graph(&[
            ("FusedConv:x", "b"),
            ("AveragePool:b", "pool_b"),
            ("FusedConv:x", "a"),
            ("AveragePool:a", "pool_a"),
        ]);
        left.onnx_opset = Some(17);
        right.onnx_opset = Some(17);
        for (l, r, name) in [(2, 3, "pool_a"), (5, 1, "pool_b")] {
            left.nodes[l].name = name.into();
            right.nodes[r].name = name.into();
            right.nodes[r].attributes = pool_defaults();
        }
        let result = diff(&left, &right);
        assert_unique(&result, &left, &right);
        assert_eq!(result.removed, [NodeId(0), NodeId(1), NodeId(3), NodeId(4)]);
        assert_eq!(result.added, [NodeId(0), NodeId(2)]);
        for (pair, (l, r)) in result.pairs.iter().zip([(2, 3), (5, 1)]) {
            assert_eq!((pair.left, pair.right), (NodeId(l), NodeId(r)));
            assert!(matches!(&pair.status, NodeStatus::Changed(change)
                if change.attributes.is_empty() && change.inputs.len() == 1));
        }

        // Same node names alone must not anchor different wires.
        right.nodes[1].name = "pool_a".into();
        right.nodes[3].name = "pool_b".into();
        assert!(diff(&left, &right).pairs.is_empty());
    }

    #[test]
    fn average_pool_defaults_are_equivalent_only_in_supported_opsets() {
        let mut left = graph(&[("AveragePool:x", "y")]);
        let mut right = left.clone();
        left.onnx_opset = Some(17);
        right.onnx_opset = Some(17);
        right.nodes[0].attributes = pool_defaults();

        assert!(diff(&left, &right).is_empty());
        assert!(diff(&right, &left).is_empty());

        for (opset, expected) in [
            (Some(7), vec!["ceil_mode"]),
            (None, vec!["auto_pad", "ceil_mode", "count_include_pad"]),
        ] {
            left.onnx_opset = opset;
            let d = diff(&left, &right);
            let NodeStatus::Changed(change) = &d.pairs[0].status else {
                panic!("expected explicit attributes to be reported: {d:?}")
            };
            assert_eq!(
                change
                    .attributes
                    .iter()
                    .map(|a| a.name.as_str())
                    .collect::<Vec<_>>(),
                expected
            );
        }

        left.onnx_opset = Some(17);
        right.nodes[0].attributes[2].value = AttributeValue::Int(1);
        let d = diff(&left, &right);
        let NodeStatus::Changed(change) = &d.pairs[0].status else {
            panic!("expected non-default change: {d:?}")
        };
        assert_eq!(change.attributes.len(), 1);
        assert_eq!(change.attributes[0].name, "count_include_pad");
        assert_eq!(change.attributes[0].right.as_deref(), Some("1"));
    }

    #[test]
    fn relocating_a_consumer_marks_its_input_changed() {
        // Feeding the same Conv a different unique producer is a real input
        // change. It must be paired with the Conv in the other graph, not
        // reported as a deleted Conv plus an unrelated added Conv.
        let l = graph(&[
            ("Input", "x"),
            ("AveragePool:x", "a"),
            ("Sigmoid:x", "b"),
            ("Conv:a", "y"),
        ]);
        let r = graph(&[
            ("Input", "x"),
            ("AveragePool:x", "a"),
            ("Sigmoid:x", "b"),
            ("Conv:b", "y"),
        ]);
        let d = diff(&l, &r);
        assert_unique(&d, &l, &r);
        let conv = d
            .pairs
            .iter()
            .find(|p| l.nodes[p.left.0 as usize].op_type == "Conv")
            .unwrap();

        assert!(matches!(conv.status, NodeStatus::Changed(_)), "{conv:?}");
        let NodeStatus::Changed(change) = &conv.status else {
            unreachable!()
        };
        assert_eq!(change.inputs.len(), 1);
    }
    #[test]
    fn unmatched_op_types_are_real_additions_and_removals() {
        let l = graph(&[
            ("Input", "x"),
            ("Relu:x", "a"),
            ("Conv:a", "b"),
            ("Sigmoid:b", "y"),
        ]);
        let r = graph(&[
            ("Input", "x"),
            ("Relu:x", "a"),
            ("Conv:a", "b"),
            ("Gelu:b", "y"),
        ]);
        let d = diff(&l, &r);
        assert_unique(&d, &l, &r);
        assert_eq!(
            d.counts(),
            DiffCounts {
                same: 3,
                changed: 0,
                removed: 1,
                added: 1
            }
        );
    }
}
/// 比较一对已配对节点的细节。
fn compare_nodes(
    left: &Graph,
    right: &Graph,
    pair: &NodePair,
    partners: &BTreeMap<NodeId, NodeId>,
    default_opset: Option<i64>,
) -> NodeChange {
    let mut change = NodeChange::default();
    let Some(left_node) = left.nodes.get(pair.left.0 as usize) else {
        return change;
    };
    let Some(right_node) = right.nodes.get(pair.right.0 as usize) else {
        return change;
    };
    change.op_type = left_node.op_type != right_node.op_type
        || left_node.domain != right_node.domain
        || left_node.overload != right_node.overload;
    change.input_count = left_node.inputs.len() != right_node.inputs.len();
    change.output_count = left_node.outputs.len() != right_node.outputs.len();

    // 属性
    fn attributes(node: &Node) -> BTreeMap<&str, &AttributeValue> {
        node.attributes
            .iter()
            .map(|a| (a.name.as_str(), &a.value))
            .collect()
    }
    fn equal(
        left_graph: &Graph,
        right_graph: &Graph,
        left: &AttributeValue,
        right: &AttributeValue,
    ) -> bool {
        match (left, right) {
            (AttributeValue::Subgraph(left), AttributeValue::Subgraph(right)) => {
                match (
                    left_graph.subgraphs.get(*left),
                    right_graph.subgraphs.get(*right),
                ) {
                    (Some(left), Some(right)) => left == right,
                    _ => false,
                }
            }
            (AttributeValue::Subgraphs(left), AttributeValue::Subgraphs(right)) => {
                left.len() == right.len()
                    && left.iter().zip(right).all(|(left, right)| {
                        match (
                            left_graph.subgraphs.get(*left),
                            right_graph.subgraphs.get(*right),
                        ) {
                            (Some(left), Some(right)) => left == right,
                            _ => false,
                        }
                    })
            }
            _ => left == right,
        }
    }
    let left_attributes = attributes(left_node);
    let right_attributes = attributes(right_node);
    let mut names: BTreeSet<&str> = BTreeSet::new();
    names.extend(left_attributes.keys().copied());
    names.extend(right_attributes.keys().copied());
    for name in names {
        let left_value = left_attributes.get(name);
        let right_value = right_attributes.get(name);
        let differs = match (left_value, right_value) {
            (Some(left_value), Some(right_value)) => !equal(left, right, left_value, right_value),
            (None, None) => false,
            (Some(value), None) | (None, Some(value)) => {
                change.op_type || !is_explicit_default(default_opset, left_node, name, value)
            }
        };
        if differs {
            change.attributes.push(AttributeChange {
                name: name.to_string(),
                left: left_value.map(|value| value.display()),
                right: right_value.map(|value| value.display()),
            });
        }
    }

    let slots = left_node.inputs.len().max(right_node.inputs.len());
    for slot in 0..slots {
        let left_input = left_node.inputs.get(slot).copied().flatten();
        let right_input = right_node.inputs.get(slot).copied().flatten();
        if !same_source(left, left_input, right, right_input, partners) {
            change.inputs.push(InputChange {
                slot: slot as u32,
                left: left_input,
                right: right_input,
            });
        }
    }

    change
}

/// 内部张量可改名；它的连接由已配对的生产者和输出槽位决定。
/// 图输入、权重和外层作用域引用则由名字标识。
fn same_source(
    left: &Graph,
    left_id: Option<ValueId>,
    right: &Graph,
    right_id: Option<ValueId>,
    partners: &BTreeMap<NodeId, NodeId>,
) -> bool {
    match (left_id, right_id) {
        (None, None) => true,
        (Some(l), Some(r)) => match (classify(left, l), classify(right, r)) {
            (ValueKind::Produced(lp), ValueKind::Produced(rp)) => {
                partners.get(&lp) == Some(&rp)
                    && left.value(l).and_then(|v| v.producer_slot)
                        == right.value(r).and_then(|v| v.producer_slot)
            }
            (lk, rk) => {
                lk == rk && left.value(l).map(|v| &v.name) == right.value(r).map(|v| &v.name)
            }
        },
        _ => false,
    }
}

/// 比较两边的图输入或图输出。
fn diff_values(
    left: &Graph,
    right: &Graph,
    partners: &BTreeMap<NodeId, NodeId>,
    graph_inputs: bool,
) -> Vec<ValueChange> {
    let pick = |graph: &Graph| -> Vec<(String, ValueId)> {
        let mut values: Vec<(String, ValueId)> = graph
            .values
            .iter()
            .filter(|value| {
                if graph_inputs {
                    value.is_graph_input()
                } else {
                    value.is_graph_output()
                }
            })
            .map(|value| (value.display_name(), value.id))
            .collect();
        // 按位置排序 —— ValueId 是按 input→output→value_info→initializer→node
        // 顺序分配的，所以同一类内的 id 顺序就是声明顺序。
        values.sort_by_key(|(_, id)| *id);
        values
    };

    let left_values = pick(left);
    let right_values = pick(right);
    let mut changes = Vec::new();
    let mut used_right: BTreeSet<usize> = BTreeSet::new();

    // 先按名字配。
    for (left_name, left_id) in &left_values {
        if let Some((index, (_, right_id))) = right_values
            .iter()
            .enumerate()
            .find(|(index, (name, _))| name == left_name && !used_right.contains(index))
        {
            used_right.insert(index);
            // 名字配上不等于"没变化"：类型/形状不同必须报出来。
            //
            // 曾经这里直接跳过（"类型差异留给展示层"），可展示层只渲染
            // `left → right`，后端不报就什么都不显示 —— 结果是左 `float32[]`
            // 右 `float32` 这种一眼可见的差异被报成「两张图结构完全一致」。
            let type_changed = match (left.value(*left_id), right.value(*right_id)) {
                (Some(l), Some(r)) => l.ty != r.ty,
                _ => false,
            };
            let source_changed = !graph_inputs
                && !same_source(left, Some(*left_id), right, Some(*right_id), partners);
            if type_changed || source_changed {
                changes.push(ValueChange {
                    name: left_name.clone(),
                    left: Some(*left_id),
                    right: Some(*right_id),
                    source_changed,
                });
            }
        } else {
            changes.push(ValueChange {
                name: left_name.clone(),
                left: Some(*left_id),
                right: None,
                source_changed: false,
            });
        }
    }
    for (index, (right_name, right_id)) in right_values.iter().enumerate() {
        if !used_right.contains(&index) {
            changes.push(ValueChange {
                name: right_name.clone(),
                left: None,
                right: Some(*right_id),
                source_changed: false,
            });
        }
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn side_labels() {
        assert_eq!(Side::Left.label(), "left");
        assert_eq!(Side::Right.label(), "right");
    }

    #[test]
    fn empty_node_change() {
        let change = NodeChange::default();
        assert!(change.is_empty());
    }
}
