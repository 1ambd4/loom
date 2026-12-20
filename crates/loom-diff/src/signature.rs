//! 结构签名与哈希。
//!
//! # 为什么不是用 `std::hash::DefaultHasher`
//!
//! 标准库明确不保证跨版本稳定，而且我们可能需要把签名写进缓存或日志。
//! 这里用 FNV-1a：十几行、无依赖、跨平台跨版本结果稳定。
//!
//! # 三类签名
//!
//! | 级别 | 内容 | 用途 |
//! |---|---|---|
//! | [`NodeSignatures::local`] | 算子、属性、输入槽位数量与来源种类 | 二级匹配（算子相同但拓扑变了） |
//! | [`NodeSignatures::deep`] | local + 递归每个输入的生产者的 deep 签名 | 一级匹配（完全相同） |
//! | [`ValueKind`] | 值是常量 / 图输入 / 节点产物 / 缺失 | 签名的一部分，也是展示信息 |
//!
//! **故意不把 initializer 的数据算进签名。** v1 只做结构 diff，
//! 两份权重数值不同不应该被判定成"结构变了"。

use loom_ir::{AttributeValue, Graph, Node, NodeId, ValueId};

use crate::defaults::is_explicit_default;

/// FNV-1a 64 位。
///
/// 选它是因为：无依赖、无随机种子、实现短到可以一眼看完、雪崩性够用。
/// 不做密码学用途，冲突概率对"几百到几千个节点"这个量级完全够。
#[derive(Debug, Clone)]
pub struct Hash(u64);

impl Hash {
    /// FNV-1a 的 offset basis。
    const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    /// FNV-1a 的 prime。
    const PRIME: u64 = 0x0000_0100_0000_01b3;

    /// 新建。
    #[must_use]
    pub fn new() -> Self {
        Self(Self::OFFSET)
    }

    /// 写入字节。
    pub fn bytes(&mut self, bytes: &[u8]) -> &mut Self {
        for byte in bytes {
            self.0 ^= u64::from(*byte);
            self.0 = self.0.wrapping_mul(Self::PRIME);
        }
        self
    }

    /// 写入一个 64 位整数。
    pub fn u64(&mut self, value: u64) -> &mut Self {
        self.bytes(&value.to_le_bytes())
    }

    /// 写入一个带长度前缀的字符串，避免 `"ab","c"` 与 `"a","bc"` 撞哈希。
    pub fn str(&mut self, text: &str) -> &mut Self {
        self.u64(text.len() as u64).bytes(text.as_bytes())
    }

    /// 写入带长度前缀的切片。
    pub fn slice<T>(&mut self, items: &[T], mut each: impl FnMut(&mut Self, &T)) -> &mut Self {
        self.u64(items.len() as u64);
        for item in items {
            each(self, item);
        }
        self
    }

    /// 取结果。
    #[must_use]
    pub fn finish(&self) -> u64 {
        self.0
    }
}

impl Default for Hash {
    fn default() -> Self {
        Self::new()
    }
}

/// 一个输入槽位的数据来源种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ValueKind {
    /// 空槽位：ONNX 用空字符串表示"这个可选输入没有"。
    Empty,
    /// initializer（常量权重）。
    Initializer,
    /// 图输入。
    GraphInput,
    /// 子图里引用了外层作用域的名字。
    OuterScope,
    /// 由某个节点生产。
    Produced(NodeId),
    /// 引用了不存在的名字（坏模型）。
    Missing,
}

/// 一张图里所有节点的签名。
#[derive(Debug, Clone)]
pub struct NodeSignatures {
    /// 每个节点每个输入槽位的来源种类。
    pub input_kinds: Vec<Vec<ValueKind>>,
    /// 一级签名：只看节点自身。
    pub local: Vec<u64>,
    /// 二级签名：含递归的输入生产者。
    pub deep: Vec<u64>,
}

impl NodeSignatures {
    /// 计算整张图的签名。
    ///
    /// 用**迭代式后序 DFS** 而不是递归：真实模型里有几千个节点的长链，
    /// 递归会爆栈；这里显式维护栈，深度只受内存限制。
    #[must_use]
    pub fn compute(graph: &Graph) -> Self {
        Self::compute_with_defaults(graph, graph.onnx_opset)
    }

    pub(crate) fn compute_with_defaults(graph: &Graph, default_opset: Option<i64>) -> Self {
        let node_count = graph.nodes.len();
        let mut input_kinds: Vec<Vec<ValueKind>> = Vec::with_capacity(node_count);
        let mut local: Vec<u64> = Vec::with_capacity(node_count);
        let mut deep: Vec<Option<u64>> = vec![None; node_count];

        for node in &graph.nodes {
            let kinds: Vec<ValueKind> = node
                .inputs
                .iter()
                .map(|slot| match slot {
                    None => ValueKind::Empty,
                    Some(value_id) => classify(graph, *value_id),
                })
                .collect();
            let signature = local_signature(node, &kinds, default_opset);
            input_kinds.push(kinds);
            local.push(signature);
        }

        // 迭代后序：栈里存 (节点, 是否已展开)。
        let mut stack: Vec<(usize, bool)> = Vec::with_capacity(node_count);
        for start in 0..node_count {
            if deep[start].is_some() {
                continue;
            }
            stack.push((start, false));
            while let Some((index, expanded)) = stack.pop() {
                if !expanded && deep[index].is_some() {
                    continue;
                }
                if expanded {
                    // 所有生产者都已算好，可以合并 deep 签名。
                    let mut hasher = Hash::new();
                    hasher.u64(local[index]);
                    if let Some(kinds) = input_kinds.get(index) {
                        hasher.slice(kinds, |hasher, kind| {
                            let producer_deep = match kind {
                                ValueKind::Produced(producer) => {
                                    // 环（理论上 DAG 不该有）用固定哨兵，避免死循环。
                                    deep.get(producer.0 as usize)
                                        .copied()
                                        .flatten()
                                        .unwrap_or(u64::MAX)
                                }
                                ValueKind::Empty => 1,
                                ValueKind::Initializer => 2,
                                ValueKind::GraphInput => 3,
                                ValueKind::OuterScope => 4,
                                ValueKind::Missing => 5,
                            };
                            hasher.u64(producer_deep);
                        });
                    }
                    hasher.u64(graph.nodes[index].outputs.len() as u64);
                    deep[index] = Some(hasher.finish());
                    continue;
                }

                // 展开前占位，回边直接使用哨兵；后序回访时写入最终签名。
                deep[index] = Some(u64::MAX);
                stack.push((index, true));
                if let Some(kinds) = input_kinds.get(index) {
                    for kind in kinds {
                        if let ValueKind::Produced(producer) = kind {
                            let producer_index = producer.0 as usize;
                            if deep.get(producer_index).is_some_and(Option::is_none) {
                                stack.push((producer_index, false));
                            }
                        }
                    }
                }
            }
        }

        Self {
            input_kinds,
            local,
            deep: deep.into_iter().map(Option::unwrap_or_default).collect(),
        }
    }
}

/// 判断一个值的数据来源。
#[must_use]
pub fn classify(graph: &Graph, value: ValueId) -> ValueKind {
    let Some(value) = graph.value(value) else {
        return ValueKind::Missing;
    };
    if let Some(producer) = value.producer {
        return ValueKind::Produced(producer);
    }
    if value.is_initializer() {
        return ValueKind::Initializer;
    }
    if value.is_graph_input() {
        return ValueKind::GraphInput;
    }
    if graph.scope.is_subgraph() {
        return ValueKind::OuterScope;
    }
    ValueKind::Missing
}

/// 一级签名：算子 + 属性 + 输入槽位数量 + 输出数量。
///
/// **不含输入来源**，这样的好处是"上游变了但本节点算子属性没变"的节点
/// 仍然能在二级匹配里配上。
fn local_signature(node: &Node, kinds: &[ValueKind], default_opset: Option<i64>) -> u64 {
    let mut hasher = Hash::new();
    hasher
        .str(&node.domain)
        .str(&node.op_type)
        .str(&node.overload);
    hasher.u64(node.inputs.len() as u64);
    hasher.u64(node.outputs.len() as u64);
    // 输入槽位的"有无"参与：`Add(x, "")` 与 `Add(x, y)` 是不同结构。
    hasher.slice(kinds, |hasher, kind| {
        hasher.u64(u64::from(!matches!(kind, ValueKind::Empty)));
    });
    // 属性按名字排序，避免声明顺序影响签名。
    let mut attributes: Vec<_> = node
        .attributes
        .iter()
        .filter(|a| !is_explicit_default(default_opset, node, &a.name, &a.value))
        .collect();
    hasher.u64(attributes.len() as u64);
    attributes.sort_by(|left, right| left.name.cmp(&right.name));
    for attribute in attributes {
        hasher.str(&attribute.name);
        feed_attribute(&mut hasher, &attribute.value);
    }
    hasher.finish()
}

/// 张量哈希只包含类型与形状。
fn feed_tensor(hasher: &mut Hash, tensor: &loom_ir::attribute::TensorLiteral) {
    hasher.u64(tensor.data_type.as_raw() as u64);
    hasher.slice(&tensor.dims, |hasher, dim| {
        hasher.u64(*dim as u64);
    });
}

fn feed_attribute(hasher: &mut Hash, value: &AttributeValue) {
    match value {
        AttributeValue::Float(raw) => {
            hasher.u64(0).u64(u64::from(raw.to_bits()));
        }
        AttributeValue::Int(raw) => {
            hasher.u64(1).u64(*raw as u64);
        }
        AttributeValue::String(text) => {
            hasher.u64(2).str(text);
        }
        AttributeValue::Tensor(tensor) => {
            hasher.u64(3);
            feed_tensor(hasher, tensor);
        }
        AttributeValue::Subgraph(index) => {
            hasher.u64(4).u64(*index as u64);
        }
        AttributeValue::SparseTensor(tensor) => {
            hasher.u64(5);
            feed_tensor(hasher, tensor);
        }
        AttributeValue::Type(kind) => {
            hasher.u64(6).str(&kind.display());
        }
        AttributeValue::Floats(values) => {
            hasher.u64(7);
            hasher.slice(values, |hasher, value| {
                hasher.u64(u64::from(value.to_bits()));
            });
        }
        AttributeValue::Ints(values) => {
            hasher.u64(8);
            hasher.slice(values, |hasher, value| {
                hasher.u64(*value as u64);
            });
        }
        AttributeValue::Strings(values) => {
            hasher.u64(9);
            hasher.slice(values, |hasher, value| {
                hasher.str(value);
            });
        }
        AttributeValue::Tensors(values) => {
            hasher.u64(10).slice(values, feed_tensor);
        }
        AttributeValue::Subgraphs(indices) => {
            hasher.u64(11);
            hasher.slice(indices, |hasher, index| {
                hasher.u64(*index as u64);
            });
        }
        AttributeValue::SparseTensors(values) => {
            hasher.u64(12).slice(values, feed_tensor);
        }
        AttributeValue::Types(values) => {
            hasher.u64(13);
            hasher.slice(values, |hasher, kind| {
                hasher.str(&kind.display());
            });
        }
        AttributeValue::Ref(name) => {
            hasher.u64(14).str(name);
        }
        AttributeValue::Unknown { raw_type } => {
            hasher.u64(15).u64(*raw_type as u64);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_is_stable_and_length_prefixed() {
        let mut first = Hash::new();
        first.str("ab").str("c");
        let mut second = Hash::new();
        second.str("a").str("bc");
        assert_ne!(first.finish(), second.finish());

        let mut third = Hash::new();
        third.str("ab").str("c");
        assert_eq!(first.finish(), third.finish());
    }

    #[test]
    fn hash_known_vector() {
        // FNV-1a 64 of the empty string is the offset basis.
        assert_eq!(Hash::new().finish(), 0xcbf2_9ce4_8422_2325);
        // FNV-1a 64 of "a" is a well-known value.
        assert_eq!(Hash::new().bytes(b"a").finish(), 0xaf63_dc4c_8601_ec8c);
    }
}
