//! opset 解析：域名归一化、有效 opset 版本查询、算子签名元数据接入。
//!
//! ONNX 的版本语义有两层（见 `doc/research/03-proto-fidelity.md`）：
//!
//! - **IR version**（`ModelProto.ir_version`）：protobuf schema + 图结构语义的版本，
//!   全模型一个。
//! - **opset version**（`ModelProto.opset_import`）：**按 domain 分别计**，
//!   一个模型里 `ai.onnx` 可以是 17、`com.microsoft` 可以是 1，二者互不相干。
//!
//! 这里负责第二层的查询，**不**负责解释算子语义 —— 那是 [`crate::opset_meta`] 里
//! 嵌入的算子签名表的事。

use std::collections::BTreeMap;

use prost_reflect::DynamicMessage;
use serde::Serialize;

use crate::tensor::get_string;

/// ONNX 标准域的域名（历史上出现过空串和 `ai.onnx` 两种写法，等价）。
pub const DEFAULT_DOMAIN: &str = "";
/// ONNX 标准域的规范名。
pub const DEFAULT_DOMAIN_CANONICAL: &str = "ai.onnx";
/// ONNX 机器学习域的规范名。
pub const ML_DOMAIN: &str = "ai.onnx.ml";
/// ONNX Runtime 贡献算子域的规范名。
pub const MS_DOMAIN: &str = "com.microsoft";

/// 把 domain 归一化成规范写法。
///
/// 空串和 `"ai.onnx"` 都表示标准域，统一成 `"ai.onnx"`：
/// 否则同一个模型里 `""` 和 `"ai.onnx"` 会被当成两个域，opset 查找就会失败。
/// 这是**真实存在的坑**：不同导出器写法不一致，Netron 也必须做同样的归一化。
#[must_use]
pub fn canonical_domain(domain: &str) -> &str {
    if domain.is_empty() {
        DEFAULT_DOMAIN_CANONICAL
    } else {
        domain
    }
}

/// 域是否是 ONNX 标准域。
#[must_use]
pub fn is_default_domain(domain: &str) -> bool {
    domain.is_empty() || domain == DEFAULT_DOMAIN_CANONICAL
}

/// 一个 domain 的 opset 版本。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OpsetImport {
    /// 归一化后的域名。
    pub domain: String,
    /// 原始域名（保留用于回写，可能与 `domain` 不同：`""` vs `"ai.onnx"`）。
    pub raw_domain: String,
    /// opset 版本。
    pub version: i64,
}

/// 一个模型（或一个 function）的 opset 集合。
///
/// 用 `BTreeMap` 而不是 `HashMap`：输出要稳定（前端展示、diff、测试快照都要求确定性顺序）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct OpsetSet {
    /// 归一化域名 → opset 信息。
    imports: BTreeMap<String, OpsetImport>,
}

impl OpsetSet {
    /// 从 `ModelProto` 或 `FunctionProto` 的 `opset_import` 字段读取。
    ///
    /// 同一个 domain 出现多次时**后者覆盖前者** —— 这与 ORT 的行为一致：
    /// 重复导入同一个域属于畸形模型，取最后一次是唯一不会静默选错的做法。
    #[must_use]
    pub fn from_proto(message: &DynamicMessage) -> Self {
        let mut imports = BTreeMap::new();
        for entry in crate::fields::messages(message, "opset_import") {
            let raw_domain = get_string(entry, "domain");
            let version = crate::tensor::get_i64(entry, "version");
            let domain = canonical_domain(&raw_domain).to_owned();
            imports.insert(
                domain.clone(),
                OpsetImport {
                    domain,
                    raw_domain,
                    version,
                },
            );
        }
        Self { imports }
    }

    /// 查询某个 domain 的 opset 版本。
    #[must_use]
    pub fn version(&self, domain: &str) -> Option<i64> {
        self.imports
            .get(canonical_domain(domain))
            .map(|import| import.version)
    }

    /// 标准域的 opset 版本。
    #[must_use]
    pub fn default_version(&self) -> Option<i64> {
        self.version(DEFAULT_DOMAIN)
    }

    /// 是否导入了某个 domain。
    #[must_use]
    pub fn contains(&self, domain: &str) -> bool {
        self.imports.contains_key(canonical_domain(domain))
    }

    /// 所有导入，按 domain 排序。
    pub fn iter(&self) -> impl Iterator<Item = &OpsetImport> {
        self.imports.values()
    }

    /// 导入数量。
    #[must_use]
    pub fn len(&self) -> usize {
        self.imports.len()
    }

    /// 是否为空（畸形模型可能没有 `opset_import`）。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.imports.is_empty()
    }
}

/// 前端展示用的 domain 短名。
#[must_use]
pub fn domain_display(domain: &str) -> &str {
    canonical_domain(domain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_domain_normalizes_empty_to_ai_onnx() {
        assert_eq!(canonical_domain(""), DEFAULT_DOMAIN_CANONICAL);
        assert_eq!(canonical_domain("ai.onnx"), DEFAULT_DOMAIN_CANONICAL);
        assert_eq!(canonical_domain("com.microsoft"), "com.microsoft");
        assert!(is_default_domain(""));
        assert!(is_default_domain("ai.onnx"));
        assert!(!is_default_domain("com.microsoft"));
    }

    #[test]
    fn empty_opset_set_is_harmless() {
        let set = OpsetSet::default();
        assert!(set.is_empty());
        assert_eq!(set.version(""), None);
        assert_eq!(set.default_version(), None);
        assert_eq!(set.iter().count(), 0);
    }

    #[test]
    fn domain_display_is_stable() {
        assert_eq!(domain_display(""), "ai.onnx");
        assert_eq!(domain_display("ai.onnx"), "ai.onnx");
        assert_eq!(domain_display("com.microsoft"), "com.microsoft");
    }
}
