use loom_ir::{AttributeValue, Node};

/// Defaults used by the diff, without changing the attributes shown in the inspector.
/// Only apply this when both sides support the default (the caller passes their lower opset).
pub(crate) fn is_explicit_default(
    opset: Option<i64>,
    node: &Node,
    name: &str,
    value: &AttributeValue,
) -> bool {
    let Some(opset) = opset else { return false };
    if node.domain != "ai.onnx" || node.op_type != "AveragePool" || !node.overload.is_empty() {
        return false;
    }

    // ONNX AveragePool schema history: auto_pad since v1, count_include_pad since v7,
    // and ceil_mode since v10. These defaults are unchanged in later schemas.
    match (name, value) {
        ("auto_pad", AttributeValue::String(value)) => opset >= 1 && value == "NOTSET",
        ("count_include_pad", AttributeValue::Int(0)) => opset >= 7,
        ("ceil_mode", AttributeValue::Int(0)) => opset >= 10,
        _ => false,
    }
}
