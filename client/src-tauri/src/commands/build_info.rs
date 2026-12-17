use serde::Serialize;

/// 编译期版本信息，前端「关于」面板用。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    /// Cargo 包版本。
    pub package_version: String,
    /// 展示用版本。
    pub display_version: String,
    /// 构建时的 git commit 短哈希。
    pub commit_hash: String,
    /// 发布渠道。
    pub channel: String,
    /// 内嵌 ONNX descriptor 对应的 ONNX 规范版本。
    ///
    /// 这就是「解析这个模型用的是哪一版 ONNX schema」的答案，必须让用户看得见：
    /// 同一个 .onnx 文件被不同版本的 schema 解读时，未知字段会被静默忽略。
    pub onnx_version: String,
}

/// 取编译期版本信息。
#[tauri::command]
#[must_use]
pub fn get_build_info() -> BuildInfo {
    BuildInfo {
        package_version: crate::build_info::package_version().to_owned(),
        display_version: crate::build_info::display_version().to_owned(),
        commit_hash: crate::build_info::commit_hash().to_owned(),
        channel: crate::build_info::channel().to_owned(),
        onnx_version: loom_onnx::DESCRIPTOR_ONNX_VERSION.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_returns_compile_time_build_info() {
        let info = get_build_info();
        assert_eq!(info.package_version, crate::build_info::package_version());
        assert_eq!(info.display_version, crate::build_info::display_version());
        assert_eq!(info.commit_hash, crate::build_info::commit_hash());
        assert!(!info.commit_hash.is_empty());
        assert_eq!(info.channel, crate::build_info::channel());
        assert!(!info.channel.is_empty());
        assert_eq!(info.onnx_version, loom_onnx::DESCRIPTOR_ONNX_VERSION);
        assert!(!info.onnx_version.is_empty());
    }
}
