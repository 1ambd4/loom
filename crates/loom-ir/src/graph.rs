//! 图：节点、值、边，以及从 `GraphProto` 构建的规范化表示。
//!
//! # 三条设计约束
//!
//! 1. **节点顺序就是原图顺序。** `nodes` 的下标即 `GraphProto.node` 的下标；
//!    [`Node::index`] 冗余存一份，是为了在 `Graph` 被当作子图嵌进父图后仍能指回原位。
//! 2. **值按名字去重。** 同一个 name 在 `input`/`output`/`value_info`/`initializer`
//!    里可能重复出现（很常见，尤其是 initializer 同时是 graph input 的 IR≥4 模型），
//!    这里合并成**一个** [`Value`]，用多个"角色"标记它。
//! 3. **悬空引用不报错。** 有的模型引用了不存在的值名（老工具链、函数内联残留）。
//!    这类情况记进 [`Graph::issues`]，图上照常显示，不阻断加载。

use std::collections::HashMap;

use loom_onnx::fields::{list, message, messages};
use prost_reflect::DynamicMessage;
use serde::Serialize;

use loom_onnx::tensor::{self, TensorMeta};

use crate::attribute::Attribute;
use crate::value::{ValueType, ValueTypeKind};

/// 节点 ID：`node` repeated 字段里的下标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
pub struct NodeId(pub u32);

impl std::fmt::Display for NodeId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "n{}", self.0)
    }
}

/// 值 ID：在本图内唯一，按**首次出现**顺序分配。
///
/// 首次出现的扫描顺序固定为 `input → output → value_info → initializer → 节点输入/输出`，
/// 这个顺序是确定性的，因此同一份模型反复构建得到相同的 `ValueId`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
pub struct ValueId(pub u32);

impl std::fmt::Display for ValueId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "v{}", self.0)
    }
}

/// 一个值在图里的"角色"。同一个值可以有多个角色。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ValueRole {
    /// `graph.input`（含 IR≥4 里出现在 input 的 initializer）。
    GraphInput,
    /// `graph.output`。
    GraphOutput,
    /// initializer（常量权重）。
    Initializer,
    /// `graph.value_info`（中间值的类型标注）。
    ValueInfo,
    /// 只作为某节点的输入出现。
    NodeInput,
    /// 作为某节点的输出出现。
    NodeOutput,
}

/// 图里的一个值（一条 tensor "线"）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Value {
    /// 值 ID。
    pub id: ValueId,
    /// 原始名字。空字符串是合法的（匿名输出），但极少见。
    pub name: String,
    /// 类型信息。没有 `value_info` 的中间值就是 `Unknown`。
    pub ty: ValueType,
    /// 角色集合（按枚举顺序去重）。
    pub roles: Vec<ValueRole>,
    /// 若这是 initializer，它的元信息（**不含数据**）。
    pub initializer: Option<TensorMeta>,
    /// 生产这个值的节点。`None` = 图输入或 initializer。
    pub producer: Option<NodeId>,
    /// 输出在生产者的 `NodeProto.output` 中的位置（从 0 开始）。
    pub producer_slot: Option<u32>,
    /// 消费这个值的节点，按原图节点顺序。
    pub consumers: Vec<NodeId>,
}

impl Value {
    /// 是否图输入。
    #[must_use]
    pub fn is_graph_input(&self) -> bool {
        self.roles.contains(&ValueRole::GraphInput)
    }

    /// 是否图输出。
    #[must_use]
    pub fn is_graph_output(&self) -> bool {
        self.roles.contains(&ValueRole::GraphOutput)
    }

    /// 是否常量（initializer）。
    #[must_use]
    pub fn is_initializer(&self) -> bool {
        self.roles.contains(&ValueRole::Initializer)
    }

    /// 展示用的短名：没名字时用 `v{id}`。
    #[must_use]
    pub fn display_name(&self) -> String {
        if self.name.is_empty() {
            self.id.to_string()
        } else {
            self.name.clone()
        }
    }
}

/// 一条边：某节点的某个输入 ← 某个值。
///
/// 单独存边而不是只靠 `Value.consumers`，是因为**同一节点可能两次消费同一个值**
/// （例如 `Add(x, x)`），这时需要区分"第几个输入槽位"。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Edge {
    /// 边的起点值。
    pub value: ValueId,
    /// 边的终点节点。
    pub node: NodeId,
    /// 终点节点的第几个输入槽位（从 0 开始）。
    pub input_index: u32,
}

/// 一个算子实例。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Node {
    /// 节点 ID。
    pub id: NodeId,
    /// 在原图 `node` repeated 字段里的下标（与 `id` 相同，保留给子图场景）。
    pub index: u32,
    /// 算子名，如 `Conv`。
    pub op_type: String,
    /// 算子域，**空串已归一化成 `ai.onnx`**（见 [`loom_onnx::opset_meta::canonical_domain`]）。
    pub domain: String,
    /// 节点名，常为空。
    pub name: String,
    /// `overload`（AI ONNX 1.17+ 引入的算子重载标识）。
    pub overload: String,
    /// 输入槽位。`None` 表示该槽位是空字符串（ONNX 用 `""` 表示"这个可选输入没有"）。
    ///
    /// **顺序与 `NodeProto.input` 严格一致**，长度也一致 —— 这样槽位号才有意义。
    pub inputs: Vec<Option<ValueId>>,
    /// 输出值。长度与 `NodeProto.output` 一致。
    pub outputs: Vec<ValueId>,
    /// 属性。
    pub attributes: Vec<Attribute>,
    /// `doc_string`。
    pub doc_string: String,
    /// `metadata_props`（1.18+）。
    pub metadata: Vec<(String, String)>,
    /// 若该节点带子图属性（If/Loop/Scan/SequenceMap），这里给出属性名 → 子图。
    ///
    /// 用 `Vec<(String, usize)>` 存属性名到 [`Graph::subgraphs`] 下标的映射。
    pub subgraph_attrs: Vec<(String, usize)>,
}

impl Node {
    /// 规范化后的 `domain::op_type`，用于展示与签名。
    #[must_use]
    pub fn op_id(&self) -> String {
        if self.domain.is_empty() || self.domain == loom_onnx::opset_meta::DEFAULT_DOMAIN_CANONICAL
        {
            self.op_type.clone()
        } else {
            format!("{}::{}", self.domain, self.op_type)
        }
    }

    /// 按名字取属性。
    #[must_use]
    pub fn attribute(&self, name: &str) -> Option<&Attribute> {
        self.attributes.iter().find(|attr| attr.name == name)
    }

    /// 实际存在的输入（跳过空槽位），保留槽位号。
    pub fn real_inputs(&self) -> impl Iterator<Item = (u32, ValueId)> + '_ {
        self.inputs
            .iter()
            .enumerate()
            .filter_map(|(slot, value)| value.map(|value| (slot as u32, value)))
    }
}

/// 图中发现的结构性问题。**不阻断加载**，只做提示。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GraphIssue {
    /// 节点输入引用了图里不存在的值名。
    UnknownInput {
        /// 节点 ID。
        node: NodeId,
        /// 输入槽位。
        slot: u32,
        /// 引用的名字。
        name: String,
    },
    /// 同一个值被多个节点生产。
    DuplicateProducer {
        /// 值名。
        name: String,
        /// 第一个生产者。
        first: NodeId,
        /// 第二个生产者。
        second: NodeId,
    },
    /// 顶层图的输出既不是图输入、也不是任何节点的输出、也不是 initializer。
    ///
    /// 这是真正的坏模型信号。**子图里同样的情况不算问题**：If/Loop 的子图
    /// 合法地引用外层作用域的值作为输出（ORT 的 `ort_github_issue_11536.onnx`、
    /// `loop_sub_one.onnx` 都是这种写法），那种情况记为
    /// [`Graph::outer_scope_refs`]。
    UnproducedOutput {
        /// 引用的名字。
        name: String,
    },
    /// initializer 与节点输出重名。
    InitializerConflict {
        /// 值名。
        name: String,
        /// 生产它的节点。
        node: NodeId,
    },
}

/// 一张完整的图（顶层图或子图）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Graph {
    /// 图名。
    pub name: String,
    /// ONNX 标准域的 opset；用于判断算子属性的默认值。
    #[serde(skip)]
    pub onnx_opset: Option<i64>,
    /// 节点，**顺序与原图一致**。
    pub nodes: Vec<Node>,
    /// 值，按首次出现顺序。
    pub values: Vec<Value>,
    /// 边（只包含解析成功的输入）。
    pub edges: Vec<Edge>,
    /// 子图，已递归展开。
    pub subgraphs: Vec<Graph>,
    /// `doc_string`。
    pub doc_string: String,
    /// `metadata_props`（1.18+）。
    pub metadata: Vec<(String, String)>,
    /// 结构性问题。
    pub issues: Vec<GraphIssue>,
    /// 是本图自己定义的值，还是引用了外层作用域的名字。
    pub scope: GraphScope,
    /// 本图引用了、但**没有在本图内生产**的值名（只对子图有意义的"闭包变量"）。
    ///
    /// 子图合法地可以读到父图的输入、initializer 和其它可见值；
    /// 展示时要标出"这条线来自外层"，而不是当成悬空错误。
    pub outer_scope_refs: Vec<String>,
}

/// 图的作用域。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GraphScope {
    /// 顶层图（`ModelProto.graph`）。
    TopLevel,
    /// 子图（If/Loop/Scan 的 body 等）。
    Subgraph,
}

impl GraphScope {
    /// 是否子图。
    #[must_use]
    pub fn is_subgraph(self) -> bool {
        matches!(self, Self::Subgraph)
    }
}

impl Graph {
    /// 按 ID 取节点。
    #[must_use]
    pub fn node(&self, id: NodeId) -> Option<&Node> {
        self.nodes.get(id.0 as usize)
    }

    /// 按 ID 取值。
    #[must_use]
    pub fn value(&self, id: ValueId) -> Option<&Value> {
        self.values.get(id.0 as usize)
    }

    /// 按名字找值 ID。名字 → ID 的映射在构建时建立，这里线性查找。
    ///
    /// 只在测试与前端按名查询时用，热路径请走 ID。
    #[must_use]
    pub fn value_id(&self, name: &str) -> Option<ValueId> {
        self.values
            .iter()
            .find(|value| value.name == name)
            .map(|value| value.id)
    }

    /// 图输入值（按 `graph.input` 顺序）。
    #[must_use]
    pub fn graph_inputs(&self) -> Vec<&Value> {
        self.values
            .iter()
            .filter(|value| value.is_graph_input())
            .collect()
    }

    /// 图输出值（按 `graph.output` 顺序）。
    #[must_use]
    pub fn graph_outputs(&self) -> Vec<&Value> {
        self.values
            .iter()
            .filter(|value| value.is_graph_output())
            .collect()
    }

    /// 从 `ModelProto` 构建顶层图。
    pub fn from_model(model: &loom_onnx::Model) -> crate::Result<Self> {
        Ok(Self::from_proto_with_opsets(
            model.graph()?,
            Some(&model.opsets()),
            GraphScope::TopLevel,
        ))
    }

    /// 从一个 `GraphProto` 构建成**子图**。
    ///
    /// 若直接构建子图，可传入其作用域的 opset 导入。
    #[must_use]
    pub fn from_proto(
        proto: &DynamicMessage,
        opsets: Option<&loom_onnx::opset_meta::OpsetSet>,
    ) -> Self {
        Self::from_proto_with_opsets(proto, opsets, GraphScope::Subgraph)
    }

    fn from_proto_with_opsets(
        proto: &DynamicMessage,
        opsets: Option<&loom_onnx::opset_meta::OpsetSet>,
        scope: GraphScope,
    ) -> Self {
        let mut builder = Builder::new(tensor::get_string(proto, "name"), scope);

        // ---- 第一遍：所有"声明"（input / output / value_info / initializer）----
        // 顺序固定，保证 ValueId 稳定。
        for (field, role) in [
            ("input", ValueRole::GraphInput),
            ("output", ValueRole::GraphOutput),
            ("value_info", ValueRole::ValueInfo),
        ] {
            for info in messages(proto, field) {
                builder.declare(info, role);
            }
        }
        for initializer in messages(proto, "initializer") {
            builder.declare_initializer(TensorMeta::from_proto(initializer).ok());
        }
        for initializer in messages(proto, "sparse_initializer") {
            builder.declare_initializer(TensorMeta::from_sparse_proto(initializer));
        }

        for (index, node) in messages(proto, "node").enumerate() {
            builder.push_node(node, index);
        }
        builder.resolve_graph_outputs();
        builder.finish(
            tensor::get_string(proto, "doc_string"),
            tensor::get_entries(proto, "metadata_props"),
            opsets.and_then(loom_onnx::opset_meta::OpsetSet::default_version),
        )
    }
}

/// 构建期的中间状态。
struct Builder {
    name: String,
    scope: GraphScope,
    nodes: Vec<Node>,
    values: Vec<Value>,
    by_name: HashMap<String, ValueId>,
    edges: Vec<Edge>,
    subgraphs: Vec<Graph>,
    issues: Vec<GraphIssue>,
}

impl Builder {
    fn new(name: String, scope: GraphScope) -> Self {
        Self {
            name,
            scope,
            nodes: Vec::new(),
            values: Vec::new(),
            by_name: HashMap::new(),
            edges: Vec::new(),
            subgraphs: Vec::new(),
            issues: Vec::new(),
        }
    }

    /// 取或创建一个值。
    fn intern(&mut self, name: &str) -> ValueId {
        if let Some(id) = self.by_name.get(name) {
            return *id;
        }
        let id = ValueId(u32::try_from(self.values.len()).unwrap_or(u32::MAX));
        self.values.push(Value {
            id,
            name: name.to_owned(),
            ty: ValueType::unknown(),
            roles: Vec::new(),
            initializer: None,
            producer: None,
            producer_slot: None,
            consumers: Vec::new(),
        });
        self.by_name.insert(name.to_owned(), id);
        id
    }

    /// 给值加一个角色（去重，保持枚举顺序）。
    fn add_role(&mut self, id: ValueId, role: ValueRole) {
        let value = &mut self.values[id.0 as usize];
        if !value.roles.contains(&role) {
            value.roles.push(role);
            value.roles.sort_unstable();
        }
    }

    /// 声明一个带名字与类型的值（input / output / value_info）。
    fn declare(&mut self, proto: &DynamicMessage, role: ValueRole) {
        let name = tensor::get_string(proto, "name");
        let id = self.intern(&name);
        self.add_role(id, role);

        // 按声明顺序优先使用图签名，再用 value_info 补全未知类型。
        let value = &mut self.values[id.0 as usize];
        if matches!(value.ty.kind, ValueTypeKind::Unknown) {
            if let Some(ty) = message(proto, "type") {
                value.ty = ValueType::from_proto(ty);
            }
        }
    }

    /// 声明一个 initializer。
    fn declare_initializer(&mut self, meta: Option<TensorMeta>) {
        let Some(meta) = meta.filter(|meta| !meta.name.is_empty()) else {
            return;
        };
        let id = self.intern(&meta.name);
        self.add_role(id, ValueRole::Initializer);

        let value = &mut self.values[id.0 as usize];
        if value.initializer.is_none() {
            value.initializer = Some(meta);
        }
        // initializer 天然有类型（dtype + dims），即使没有 value_info 也补上。
        if matches!(value.ty.kind, ValueTypeKind::Unknown) {
            if let Some(meta) = &value.initializer {
                value.ty = ValueType::from_tensor_meta(meta);
            }
        }
    }

    /// 加入一个节点。输出值可能首次出现，这里就地 intern。
    fn push_node(&mut self, proto: &DynamicMessage, index: usize) {
        let id = NodeId(u32::try_from(index).unwrap_or(u32::MAX));
        let raw_domain = tensor::get_string(proto, "domain");
        let domain = loom_onnx::opset_meta::canonical_domain(&raw_domain).to_owned();
        let op_type = tensor::get_string(proto, "op_type");
        let name = tensor::get_string(proto, "name");
        let overload = tensor::get_string(proto, "overload");
        let doc_string = tensor::get_string(proto, "doc_string");
        let metadata = tensor::get_entries(proto, "metadata_props");

        // intern 后 ID 已稳定。即使生产者在后面声明，也可以直接登记边。
        let mut inputs = Vec::new();
        for (slot, input) in list(proto, "input").iter().enumerate() {
            let name = input.as_str().unwrap_or_default();
            if name.is_empty() {
                inputs.push(None);
                continue;
            }
            let value = self.intern(name);
            self.add_role(value, ValueRole::NodeInput);
            inputs.push(Some(value));
            self.edges.push(Edge {
                value,
                node: id,
                input_index: slot as u32,
            });
            let consumers = &mut self.values[value.0 as usize].consumers;
            // 同一算子可多次使用一个值。保留各槽的边，消费者只登记一次。
            if consumers.last() != Some(&id) {
                consumers.push(id);
            }
        }

        let mut outputs: Vec<ValueId> = Vec::new();
        for (slot, output) in list(proto, "output").iter().enumerate() {
            let output_name = output.as_str().unwrap_or_default();
            let value_id = self.intern(output_name);
            self.add_role(value_id, ValueRole::NodeOutput);
            if let Some(previous) = self.values[value_id.0 as usize].producer {
                if previous != id {
                    self.issues.push(GraphIssue::DuplicateProducer {
                        name: output_name.to_owned(),
                        first: previous,
                        second: id,
                    });
                }
            } else {
                self.values[value_id.0 as usize].producer = Some(id);
                self.values[value_id.0 as usize].producer_slot = Some(slot as u32);
            }
            outputs.push(value_id);
        }

        // 属性：子图在这里统一构建并登记到 `self.subgraphs`，
        // 属性值里只留索引（避免同一棵子树存两份导致嵌套模型指数膨胀）。
        let mut attributes: Vec<Attribute> = Vec::new();
        let mut subgraph_attrs: Vec<(String, usize)> = Vec::new();
        for attr_proto in messages(proto, "attribute") {
            let mut attribute = Attribute::from_proto(attr_proto);
            match &mut attribute.value {
                crate::attribute::AttributeValue::Subgraph(slot) => {
                    if let Some(graph_proto) = message(attr_proto, "g") {
                        *slot = self.subgraphs.len();
                        self.subgraphs.push(Graph::from_proto(graph_proto, None));
                        subgraph_attrs.push((attribute.name.clone(), *slot));
                    }
                }
                crate::attribute::AttributeValue::Subgraphs(slots) => {
                    for (slot, graph_proto) in slots.iter_mut().zip(messages(attr_proto, "graphs"))
                    {
                        *slot = self.subgraphs.len();
                        self.subgraphs.push(Graph::from_proto(graph_proto, None));
                        subgraph_attrs.push((attribute.name.clone(), *slot));
                    }
                }
                _ => {}
            }
            attributes.push(attribute);
        }

        self.nodes.push(Node {
            id,
            index: id.0,
            op_type,
            domain,
            name,
            overload,
            inputs,
            outputs,
            attributes,
            doc_string,
            metadata,
            subgraph_attrs,
        });
    }

    fn resolve_graph_outputs(&mut self) {
        self.issues.extend(
            self.values
                .iter()
                .filter(|v| v.is_initializer())
                .filter_map(|v| {
                    Some(GraphIssue::InitializerConflict {
                        name: v.name.clone(),
                        node: v.producer?,
                    })
                }),
        );
    }

    fn finish(
        self,
        doc_string: String,
        metadata: Vec<(String, String)>,
        onnx_opset: Option<i64>,
    ) -> Graph {
        // 「声明了但没人生产、也不是图输入/initializer」的值：
        // - 顶层图：真正的坏模型（graph.output 指向一个不存在的值）→ issue
        // - 子图：这是合法的**闭包引用**（If/Loop 的 body 读外层作用域的值），
        //   只记进 `outer_scope_refs`，不算错误。
        let mut issues = self.issues;
        let mut outer_scope_refs: Vec<String> = Vec::new();

        for value in &self.values {
            let unproduced =
                value.producer.is_none() && !value.is_initializer() && !value.is_graph_input();
            if !unproduced {
                continue;
            }
            if self.scope.is_subgraph() {
                outer_scope_refs.push(value.name.clone());
            } else if value.is_graph_output() {
                issues.push(GraphIssue::UnproducedOutput {
                    name: value.name.clone(),
                });
            }
        }

        Graph {
            name: self.name,
            onnx_opset,
            nodes: self.nodes,
            values: self.values,
            edges: self.edges,
            subgraphs: self.subgraphs,
            doc_string,
            metadata,
            issues,
            scope: self.scope,
            outer_scope_refs,
        }
    }
}

impl ValueType {
    /// 从 initializer 的元信息构造类型（initializer 自带 dtype 与 dims）。
    #[must_use]
    pub fn from_tensor_meta(meta: &TensorMeta) -> Self {
        let dims: Vec<loom_onnx::tensor::Dimension> = meta
            .dims
            .iter()
            .map(|dim| loom_onnx::tensor::Dimension::Fixed(*dim))
            .collect();
        Self {
            kind: ValueTypeKind::Tensor {
                elem_type: meta.data_type,
                // 注意：`dims` 为空在 ONNX 里表示**标量**，而不是"未知形状"，
                // 所以这里给 `Some(vec![])` 而不是 `None`。
                shape: Some(dims),
            },
        }
    }
}

/// 读一个 repeated string 字段。
#[cfg(test)]
mod tests {
    use prost_reflect::{DynamicMessage, Value as ProtoValue};

    use super::*;
    use crate::attribute::AttributeValue;

    fn graph_proto() -> DynamicMessage {
        DynamicMessage::new(loom_onnx::descriptor::graph_descriptor())
    }

    fn node_proto(op_type: &str, inputs: &[&str], outputs: &[&str]) -> DynamicMessage {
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

    fn value_info_proto(
        name: &str,
        elem_type: loom_onnx::tensor::DataType,
        dims: &[i64],
    ) -> DynamicMessage {
        let mut info = DynamicMessage::new(loom_onnx::descriptor::value_info_descriptor());
        info.set_field_by_name("name", ProtoValue::String(name.to_owned()));

        // TypeProto.value 是 oneof，只能通过 Tensor 分支设 elem_type 与 shape。
        let mut tensor = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::TYPE_PROTO_TENSOR,
        ));
        let mut shape = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::TENSOR_SHAPE,
        ));
        let dim_values: Vec<ProtoValue> = dims
            .iter()
            .map(|dim| {
                let mut dimension = DynamicMessage::new(loom_onnx::descriptor::message(
                    loom_onnx::descriptor::DIMENSION,
                ));
                dimension.set_field_by_name("dim_value", ProtoValue::I64(*dim));
                ProtoValue::Message(dimension)
            })
            .collect();
        shape.set_field_by_name("dim", ProtoValue::List(dim_values));
        tensor.set_field_by_name("elem_type", ProtoValue::I32(elem_type.as_raw()));
        tensor.set_field_by_name("shape", ProtoValue::Message(shape));

        let mut type_proto = DynamicMessage::new(loom_onnx::descriptor::message(
            loom_onnx::descriptor::TYPE_PROTO,
        ));
        type_proto.set_field_by_name("tensor_type", ProtoValue::Message(tensor));
        info.set_field_by_name("type", ProtoValue::Message(type_proto));
        info
    }

    fn set_list(graph: &mut DynamicMessage, field: &str, items: Vec<DynamicMessage>) {
        graph.set_field_by_name(
            field,
            ProtoValue::List(items.into_iter().map(ProtoValue::Message).collect()),
        );
    }

    #[test]
    fn repeated_inputs_keep_slot_edges_and_one_consumer() {
        let mut proto = graph_proto();
        set_list(
            &mut proto,
            "node",
            vec![
                node_proto("Custom", &["x", "", "x"], &["out"]),
                node_proto("Source", &[], &["x"]),
            ],
        );
        let graph = Graph::from_proto(&proto, None);
        let x = graph.value_id("x").unwrap();
        assert_eq!(graph.nodes[0].inputs, [Some(x), None, Some(x)]);
        assert_eq!(graph.value(x).unwrap().consumers, [NodeId(0)]);
        assert_eq!(graph.value(x).unwrap().producer, Some(NodeId(1)));
        assert_eq!(
            graph
                .edges
                .iter()
                .map(|e| e.input_index)
                .collect::<Vec<_>>(),
            [0, 2]
        );
    }

    /// 一个最小的两层图：input → Conv → Relu → output。
    fn simple_graph() -> DynamicMessage {
        let mut graph = graph_proto();
        graph.set_field_by_name("name", ProtoValue::String("test_graph".to_owned()));
        set_list(
            &mut graph,
            "input",
            vec![value_info_proto(
                "x",
                loom_onnx::tensor::DataType::Float,
                &[1, 3, 8, 8],
            )],
        );
        set_list(
            &mut graph,
            "output",
            vec![value_info_proto(
                "y",
                loom_onnx::tensor::DataType::Float,
                &[1, 3, 8, 8],
            )],
        );
        set_list(
            &mut graph,
            "node",
            vec![
                node_proto("Conv", &["x", "w"], &["h"]),
                node_proto("Relu", &["h"], &["y"]),
            ],
        );

        let mut weight = DynamicMessage::new(loom_onnx::descriptor::tensor_descriptor());
        weight.set_field_by_name("name", ProtoValue::String("w".to_owned()));
        weight.set_field_by_name(
            "data_type",
            ProtoValue::I32(loom_onnx::tensor::DataType::Float.as_raw()),
        );
        weight.set_field_by_name(
            "dims",
            ProtoValue::List(vec![
                ProtoValue::I64(3),
                ProtoValue::I64(3),
                ProtoValue::I64(1),
                ProtoValue::I64(1),
            ]),
        );
        set_list(&mut graph, "initializer", vec![weight]);
        graph
    }

    #[test]
    fn builds_nodes_values_and_edges() {
        let graph = Graph::from_proto(&simple_graph(), None);

        assert_eq!(graph.name, "test_graph");
        assert_eq!(graph.nodes.len(), 2);
        assert_eq!(graph.scope, GraphScope::Subgraph);
        assert!(graph.issues.is_empty(), "{:?}", graph.issues);

        // input/output 声明在前，所以 x=0, y=1。
        let x = graph.value_id("x").expect("x");
        let y = graph.value_id("y").expect("y");
        assert!(graph.value(x).unwrap().is_graph_input());
        assert!(graph.value(y).unwrap().is_graph_output());

        // Conv 的输出 h 由节点 0 生产，被节点 1 消费。
        let h = graph.value_id("h").expect("h");
        assert_eq!(graph.value(h).unwrap().producer, Some(NodeId(0)));
        assert_eq!(graph.value(h).unwrap().consumers, vec![NodeId(1)]);

        // 边：x→Conv(0), w→Conv(1), h→Relu(0) —— 共 3 条，槽位号正确。
        assert_eq!(graph.edges.len(), 3);
        let conv_edges: Vec<&Edge> = graph
            .edges
            .iter()
            .filter(|edge| edge.node == NodeId(0))
            .collect();
        assert_eq!(conv_edges[0].input_index, 0);
        assert_eq!(conv_edges[1].input_index, 1);
    }

    #[test]
    fn initializer_is_constant_with_type() {
        let graph = Graph::from_proto(&simple_graph(), None);
        let w = graph.value_id("w").expect("w");
        let value = graph.value(w).unwrap();
        assert!(value.is_initializer());
        assert_eq!(value.producer, None);
        // 没有 value_info 也要能从 initializer 推出类型。
        assert_eq!(value.ty.display(), "float32[3, 3, 1, 1]");
        let meta = value.initializer.as_ref().expect("meta");
        assert_eq!(meta.elements, 9);
    }

    #[test]
    fn empty_input_slot_is_not_an_edge() {
        let mut graph = graph_proto();
        set_list(
            &mut graph,
            "node",
            vec![node_proto("Dropout", &["x", "", "ratio"], &["y"])],
        );
        let graph = Graph::from_proto(&graph, None);
        let node = &graph.nodes[0];
        assert_eq!(node.inputs.len(), 3);
        assert_eq!(node.inputs[1], None);
        // 只有两个真实输入。
        assert_eq!(node.real_inputs().count(), 2);
    }

    #[test]
    fn duplicate_producer_is_reported() {
        let mut graph = graph_proto();
        set_list(
            &mut graph,
            "node",
            vec![
                node_proto("Relu", &["x"], &["same"]),
                node_proto("Sigmoid", &["x"], &["same"]),
            ],
        );
        let graph = Graph::from_proto(&graph, None);
        assert!(graph.issues.iter().any(
            |issue| matches!(issue, GraphIssue::DuplicateProducer { name, .. } if name == "same")
        ));
    }

    #[test]
    fn top_level_unproduced_output_is_an_issue() {
        let mut graph = graph_proto();
        set_list(
            &mut graph,
            "output",
            vec![value_info_proto(
                "ghost",
                loom_onnx::tensor::DataType::Float,
                &[],
            )],
        );
        // 顶层：真错误。
        let top = Graph::from_proto_with_opsets(&graph, None, GraphScope::TopLevel);
        assert!(top.issues.iter().any(
            |issue| matches!(issue, GraphIssue::UnproducedOutput { name } if name == "ghost")
        ));
        assert!(top.outer_scope_refs.is_empty());

        // 子图：闭包引用，不是错误。
        let sub = Graph::from_proto(&graph, None);
        assert!(sub.issues.is_empty(), "{:?}", sub.issues);
        assert_eq!(sub.outer_scope_refs, vec!["ghost".to_owned()]);
    }

    #[test]
    fn subgraph_attributes_are_indexed_once() {
        // 构造一个带 If 节点的图，两个分支各有一个节点。
        let mut branch = graph_proto();
        branch.set_field_by_name("name", ProtoValue::String("then_branch".to_owned()));
        set_list(
            &mut branch,
            "node",
            vec![node_proto("Identity", &["x"], &["out"])],
        );

        let mut if_node = node_proto("If", &["cond"], &["result"]);
        let mut then_attr = DynamicMessage::new(loom_onnx::descriptor::attribute_descriptor());
        then_attr.set_field_by_name("name", ProtoValue::String("then_branch".to_owned()));
        then_attr.set_field_by_name("g", ProtoValue::Message(branch));

        let mut else_attr = DynamicMessage::new(loom_onnx::descriptor::attribute_descriptor());
        else_attr.set_field_by_name("name", ProtoValue::String("else_branch".to_owned()));
        let mut else_branch = graph_proto();
        else_branch.set_field_by_name("name", ProtoValue::String("else_branch".to_owned()));
        else_attr.set_field_by_name("g", ProtoValue::Message(else_branch));

        if_node.set_field_by_name(
            "attribute",
            ProtoValue::List(vec![
                ProtoValue::Message(then_attr),
                ProtoValue::Message(else_attr),
            ]),
        );

        let mut graph = graph_proto();
        set_list(&mut graph, "node", vec![if_node]);
        let graph = Graph::from_proto(&graph, None);

        assert_eq!(graph.nodes.len(), 1);
        assert_eq!(graph.subgraphs.len(), 2, "子图只应构建一次");
        assert_eq!(graph.nodes[0].subgraph_attrs.len(), 2);
        assert_eq!(graph.subgraphs[0].name, "then_branch");
        assert_eq!(graph.subgraphs[1].name, "else_branch");
        assert!(graph.subgraphs.iter().all(|sub| sub.scope.is_subgraph()));

        // 属性里存的是索引，不是图的副本（避免嵌套时指数膨胀）。
        let then_attr = graph.nodes[0].attribute("then_branch").expect("attr");
        assert!(matches!(then_attr.value, AttributeValue::Subgraph(0)));
    }

    #[test]
    fn node_domain_is_canonicalized() {
        let mut node = node_proto("Gemm", &["a"], &["b"]);
        node.set_field_by_name("domain", ProtoValue::String(String::new()));
        let mut graph = graph_proto();
        set_list(&mut graph, "node", vec![node]);
        let graph = Graph::from_proto(&graph, None);
        assert_eq!(graph.nodes[0].domain, "ai.onnx");
        assert_eq!(graph.nodes[0].op_id(), "Gemm");

        let mut custom = node_proto("FusedGemm", &["a"], &["b"]);
        custom.set_field_by_name("domain", ProtoValue::String("com.microsoft".to_owned()));
        let mut graph = graph_proto();
        set_list(&mut graph, "node", vec![custom]);
        let graph = Graph::from_proto(&graph, None);
        assert_eq!(graph.nodes[0].op_id(), "com.microsoft::FusedGemm");
    }

    #[test]
    fn value_ids_are_deterministic_across_builds() {
        let proto = simple_graph();
        let first = Graph::from_proto(&proto, None);
        let second = Graph::from_proto(&proto, None);
        let names: Vec<&str> = first.values.iter().map(|v| v.name.as_str()).collect();
        let names_again: Vec<&str> = second.values.iter().map(|v| v.name.as_str()).collect();
        assert_eq!(names, names_again);
    }
}
