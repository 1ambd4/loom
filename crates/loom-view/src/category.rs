//! 算子 → Netron 配色分类。
//!
//! # 为什么是一张手写表
//!
//! Netron 的分类来自 `source/onnx-metadata.json`（5.9 MB，907 个算子）。
//! 我们只需要「归类 → 一个 CSS class」，而 `grapher.css` 里只有 12 条配色规则，
//! 所以把 ONNX 标准域的常用算子直接映射成这 12 个分类就够了：
//! 未收录的算子返回 `None`，走 grapher 的中性样式 —— 不会画错，只是没有颜色。
//!
//! 表的来源是 `3rd/netron/source/onnx-metadata.json` 里 `category` 字段的
//! 实际取值（见 `doc/research/01-netron-render.md` 中的「算子配色」）。

/// 查一个算子（op_type）的 Netron 分类。
///
/// 返回 `None` 表示该算子没有配色，前端会用中性样式画。
/// 只认标准域 `ai.onnx` 的算子名；自定义域的算子不做映射。
#[must_use]
pub fn category_for(op_type: &str) -> Option<&'static str> {
    Some(match op_type {
        // -- Layer ----------------------------------------------------------
        "Conv" | "ConvInteger" | "ConvTranspose" | "FusedConv" | "GRU" | "Gemm" | "LSTM"
        | "RNN" => "Layer",
        // -- Activation -----------------------------------------------------
        "Clip" | "Elu" | "HardSigmoid" | "HardSwish" | "LeakyRelu" | "LogSoftmax" | "PRelu"
        | "QuickGelu" | "Relu" | "Selu" | "Sigmoid" | "Softmax" | "Softplus" | "Softsign"
        | "Tanh" | "ThresholdedRelu" => "Activation",
        // -- Pool -----------------------------------------------------------
        "AveragePool" | "GlobalAveragePool" | "GlobalLpPool" | "GlobalMaxPool" | "LpPool"
        | "MaxPool" | "MaxRoiPool" => "Pool",
        // -- Normalization --------------------------------------------------
        "BatchNormalization"
        | "InstanceNormalization"
        | "LRN"
        | "LayerNormalization"
        | "LpNormalization"
        | "SimplifiedLayerNormalization"
        | "SkipLayerNormalization"
        | "SkipSimplifiedLayerNormalization" => "Normalization",
        // -- Attention ------------------------------------------------------
        "Attention"
        | "DecoderAttention"
        | "DecoderMaskedMultiHeadAttention"
        | "DecoderMaskedSelfAttention"
        | "GroupQueryAttention"
        | "LongformerAttention"
        | "MultiHeadAttention"
        | "PackedAttention"
        | "PackedMultiHeadAttention"
        | "QAttention"
        | "QOrderedAttention"
        | "QOrderedLongformerAttention"
        | "SparseAttention" => "Attention",
        // -- Shape ----------------------------------------------------------
        "Flatten" | "Reshape" | "Tile" => "Shape",
        // -- Transform ------------------------------------------------------
        "Gather" | "RotaryEmbedding" | "Squeeze" | "Transpose" | "Unsqueeze" => "Transform",
        // -- Tensor ---------------------------------------------------------
        "Concat" | "Pad" | "Slice" | "Split" => "Tensor",
        // -- Data -----------------------------------------------------------
        "Crop" | "ImageScaler" | "Upsample" => "Data",
        // -- Constant -------------------------------------------------------
        "Constant" => "Constant",
        // -- Dropout --------------------------------------------------------
        "Dropout" => "Dropout",
        // -- Quantization ---------------------------------------------------
        "DequantizeLinear" | "DynamicQuantizeLinear" | "QuantizeLinear" => "Quantization",
        // -- Recurrent / misc ----------------------------------------------
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::category_for;

    #[test]
    fn known_operators_map_to_netron_categories() {
        assert_eq!(category_for("Conv"), Some("Layer"));
        assert_eq!(category_for("Relu"), Some("Activation"));
        assert_eq!(category_for("MaxPool"), Some("Pool"));
        assert_eq!(category_for("Reshape"), Some("Shape"));
        assert_eq!(category_for("Add"), None);
    }
}
