//! 模型加载与对比命令。
//!
//! 模型命令都是**纯函数式**的：不持有全局状态，每次调用重新解析文件。
//! 这样最省事，代价是重复打开同一文件会重复解析 —— v1 的模型远小于
//! 让这个代价变得可见的规模，等真的有性能问题时再加缓存（`State<AppState>`）。

use std::path::PathBuf;

use loom_ir::Graph;
use loom_onnx::Model;
use loom_view::{DiffView, GraphView};

use crate::error::CommandError;

fn load_model(path: PathBuf) -> Result<(Model, Graph), CommandError> {
    let model = Model::from_path(path)?;
    let graph = Graph::from_model(&model)?;
    Ok((model, graph))
}

/// 打开一个模型并返回单模型视图。
///
/// `path` 是绝对路径（前端由原生文件对话框拿到后原样传回来）。
#[tauri::command]
pub fn open_model(path: PathBuf) -> Result<GraphView, CommandError> {
    let (model, graph) = load_model(path)?;
    Ok(loom_view::build_graph_view(&model, &graph)?)
}

/// 对比两个模型并返回双模型视图。
#[tauri::command]
pub fn diff_models(left: PathBuf, right: PathBuf) -> Result<DiffView, CommandError> {
    let (left_model, left_graph) = load_model(left)?;
    let (right_model, right_graph) = load_model(right)?;
    let diff = loom_diff::diff(&left_graph, &right_graph);
    Ok(loom_view::build_diff_view(
        &left_model,
        &left_graph,
        &right_model,
        &right_graph,
        &diff,
    )?)
}

/// 读取用户选择的 ORT/Chrome trace。解析与汇总由前端完成，原文件不会被修改。
#[tauri::command]
pub async fn read_profile(path: PathBuf) -> Result<String, CommandError> {
    tauri::async_runtime::spawn_blocking(move || std::fs::read_to_string(path))
        .await
        .map_err(|error| CommandError::new("internal", error.to_string()))?
        .map_err(CommandError::from)
}

/// 按需重新读取模型，避免把所有权重的长预览打包进图视图。
#[tauri::command]
pub async fn tensor_preview(
    path: PathBuf,
    name: String,
    location: Option<[usize; 3]>,
) -> Result<Option<Vec<String>>, CommandError> {
    let model = Model::from_path(path)?;
    Ok(loom_view::expanded_preview(&model, &name, location))
}
