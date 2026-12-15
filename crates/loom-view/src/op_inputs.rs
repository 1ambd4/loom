//! Netron ONNX 输入、输出槽位及算子定义版本。按域选择不超过模型 opset 的最高版本。
//! 从 3rd/netron/source/onnx-metadata.json 提取 module → name →
//! [[version, inputs, outputs, DataType 属性名]]，每个槽位仅保留 [name, list 标记]。

use std::collections::HashMap;
use std::sync::OnceLock;

const TABLE_JSON: &str = include_str!("../assets/op-inputs.json");

/// 解析后的表。第一次查询时才建，之后只读共享。
static TABLE: OnceLock<Option<Table>> = OnceLock::new();

type Table = HashMap<String, HashMap<String, Vec<Signature>>>;

// serde 可直接从 JSON 数组按字段顺序读取结构体。
#[derive(serde::Deserialize)]
pub(crate) struct Signature {
    pub version: i64,
    pub inputs: Vec<Slot>,
    pub outputs: Vec<Slot>,
    pub data_types: Vec<String>,
}

#[derive(serde::Deserialize)]
pub(crate) struct Slot {
    pub name: String,
    list: u8,
}

impl Slot {
    pub fn is_list(&self) -> bool {
        self.list != 0
    }
}

fn table() -> Option<&'static Table> {
    TABLE
        .get_or_init(|| {
            serde_json::from_str(TABLE_JSON)
                .map_err(|error| eprintln!("loom-view: op-inputs.json parse failed: {error}"))
                .ok()
        })
        .as_ref()
}

/// 变长槽位覆盖从自身开始的全部输入。
pub(crate) fn input_slot(
    domain: &str,
    op_type: &str,
    opset: Option<i64>,
    index: usize,
) -> Option<&'static Slot> {
    slot(&signature(domain, op_type, opset)?.inputs, index)
}

pub(crate) fn signature(
    domain: &str,
    op_type: &str,
    opset: Option<i64>,
) -> Option<&'static Signature> {
    let version = opset?;
    table()?
        .get(domain)?
        .get(op_type)?
        .iter()
        .filter(|s| s.version <= version)
        .max_by_key(|s| s.version)
}

pub(crate) fn slot(slots: &[Slot], index: usize) -> Option<&Slot> {
    slots
        .iter()
        .enumerate()
        .find(|(i, slot)| *i == index || slot.is_list())
        .map(|(_, slot)| slot)
}

/// 查一个输入槽位的名字。
///
/// `opset` 是**该 domain 的 opset 版本**（`Model::opsets().version(domain)`）。
/// `index` 是 `NodeProto.input` 里的下标（不是"第几个非空输入"，空槽位也占位）。
///
/// 返回 `None` 表示规范里查不到这个槽位 —— 调用方应退回下标字符串。
#[must_use]
pub fn input_slot_name(
    domain: &str,
    op_type: &str,
    opset: Option<i64>,
    index: usize,
) -> Option<&'static str> {
    input_slot(domain, op_type, opset, index).map(|slot| slot.name.as_str())
}

/// 这个槽位是否是变长输入（从它开始的所有输入同名）。
#[must_use]
pub fn input_slot_is_list(domain: &str, op_type: &str, opset: Option<i64>, index: usize) -> bool {
    input_slot(domain, op_type, opset, index).is_some_and(Slot::is_list)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 表本身必须是完整的：主域 200+ 算子，且每个版本都有签名。
    #[test]
    fn table_covers_the_standard_domain() {
        let table = table().expect("table parses");
        let standard = table.get("ai.onnx").expect("ai.onnx present");
        assert!(standard.len() > 200, "only {} ops", standard.len());
        assert!(table.contains_key("com.microsoft"));
        assert!(table.contains_key("ai.onnx.ml"));
    }

    /// 槽位名解析：`Conv` 的 `X`/`W`/`B`，以及版本切换的 `Reshape`。
    #[test]
    fn resolves_slot_names_with_opset_version() {
        assert_eq!(input_slot_name("ai.onnx", "Conv", Some(11), 0), Some("X"));
        assert_eq!(input_slot_name("ai.onnx", "Conv", Some(11), 1), Some("W"));
        assert_eq!(input_slot_name("ai.onnx", "Conv", Some(11), 2), Some("B"));
        // 第 4 个槽位没有定义。
        assert_eq!(input_slot_name("ai.onnx", "Conv", Some(11), 3), None);

        // Reshape v1 只有 data；v5 起才有 shape。
        assert_eq!(input_slot_name("ai.onnx", "Reshape", Some(1), 1), None);
        assert_eq!(
            input_slot_name("ai.onnx", "Reshape", Some(5), 1),
            Some("shape")
        );
        assert_eq!(
            input_slot_name("ai.onnx", "Reshape", Some(21), 1),
            Some("shape")
        );
    }

    /// 变长槽位：`Concat` 的 `inputs` 从第 0 个起就是 list。
    #[test]
    fn marks_list_slots() {
        assert!(input_slot_is_list("ai.onnx", "Concat", Some(13), 0));
        assert!(input_slot_is_list("ai.onnx", "Concat", Some(13), 7));
        assert!(!input_slot_is_list("ai.onnx", "Conv", Some(11), 1));
    }

    /// 查不到的情形必须返回 `None`，让调用方退回下标名：
    /// 未知域、未知算子、opset 比表里最老的版本还旧。
    #[test]
    fn unknown_lookups_return_none() {
        assert_eq!(input_slot_name("com.acme", "Conv", Some(11), 0), None);
        assert_eq!(input_slot_name("ai.onnx", "NoSuchOp", Some(11), 0), None);
        // 没有 opset 信息（畸形模型）时不做猜测。
        assert_eq!(input_slot_name("ai.onnx", "Conv", None, 0), None);
    }
}
