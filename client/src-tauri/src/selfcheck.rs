//! 启动自检（仅开发/CI 用，正常运行时完全不参与）。
//!
//! 为什么需要它：打包产物的验证在此之前一直依赖 headless Chrome + 打桩的
//! `invoke`，那条路能证明 React 逻辑对，但**证明不了真实 WebKit 窗口里
//! 资源加载成功、IPC 通、图真的画出来了**。截图又因为系统权限拿不到。
//!
//! 做法：设置 `LOOM_SELFCHECK_OUT=<path>` 时，主窗口加载完成后注入一段
//! 脚本，把页面实际状态（DOM 是否渲染、IPC 是否可用、SVG 是否产出）通过
//! 一个回传命令写成 JSON。**不设这个环境变量时，这里一行都不会执行。**
//!
//! 注意：这段代码只在设置了环境变量的进程里被调用，不要把它当成产品功能。

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// 自检回传的页面状态。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfCheckReport {
    /// 页面 `<title>`。
    pub title: String,
    /// `document.readyState`。
    pub ready_state: String,
    /// body 上可见文本的字符数（为 0 说明是白屏）。
    pub text_length: usize,
    /// `svg` 元素数量（>0 说明 Netron 渲染器真的产出了图形）。
    pub svg_count: usize,
    /// 渲染出的节点元素数量。
    pub node_count: usize,
    /// 页面里出现过的按钮文案，用来确认工具栏装配成功。
    pub button_labels: Vec<String>,
    /// Tauri IPC 桥是否注入。
    pub ipc_available: bool,
    /// body 前若干字符，便于人眼判断当前停在哪一屏。
    pub text_excerpt: String,
    /// 渲染器依赖的浏览器原语探测结果。
    pub primitives: Primitives,
    /// 真实 IPC 往返：`open_model` 返回的节点数；未执行或失败为 None。
    pub ipc_node_count: Option<usize>,
    /// 真实 IPC 失败时的错误文本。
    pub ipc_error: Option<String>,
    pub ipc_view_bytes: Option<usize>,
    pub ipc_detail_ok: Option<bool>,
    pub diff_ipc_ms: Option<f64>,
    pub diff_visible_ms: Option<f64>,
    /// 完整 UI 链路渲染出的 SVG 数。
    pub rendered_svg_count: usize,
    /// 完整 UI 链路渲染出的节点数（.node 元素）。
    pub rendered_node_count: i64,
    /// 完整 UI 链路渲染出的边数。
    pub rendered_edge_count: usize,
    /// 渲染后页面文本长度。
    pub rendered_text_length: usize,
    /// 渲染后页面文本前 500 字，用来确认停在正确的界面。
    pub rendered_text_excerpt: String,
    /// 主图宿主 `.netron-graph` 的屏幕宽度（0 说明没占据布局）。
    pub rendered_svg_width: f64,
    /// 主图宿主的屏幕高度。
    pub rendered_svg_height: f64,
    /// 主图宿主内部的 SVG 数量。
    pub rendered_graph_svg_count: usize,
    /// 主图根 `<g>` 的 transform —— 有值说明真的做了缩放/平移。
    pub rendered_transform: Option<String>,
    /// 渲染链路抛出的错误（有值即渲染失败）。
    pub rendered_error: Option<String>,
    /// 交互探针：派发滚轮前的根 `<g>` transform。
    pub interaction_transform_before: Option<String>,
    /// 派发一次滚轮放大后的 transform（应改变 scale）。
    pub interaction_transform_after_wheel: Option<String>,
    /// 一次左键拖动后的 transform（应改变 translate）。
    pub interaction_transform_after_drag: Option<String>,
    /// 普通滚轮是否被错误地当成了缩放（应为 false）。
    pub interaction_plain_wheel_does_not_zoom: bool,
    /// Ctrl+滚轮是否改变了缩放。
    pub interaction_scale_changed: bool,
    /// 拖动是否平移了视图。
    pub interaction_panned: bool,
    /// 交互探针抛出的错误。
    pub interaction_error: Option<String>,
    /// diff 视图里的图宿主数量（应为 2）。
    pub diff_pane_count: i64,
    /// 两栏各自的根 `<g>` transform（现在只是常量内容边距，不携带视口信息）。
    pub diff_pane_transforms: Vec<Option<String>>,
    /// 两栏各自的视口读数；两侧 scale/canvasWidth/scroll 全部相等才算共享布局。
    pub diff_pane_viewports: Vec<serde_json::Value>,
    /// 两栏 transform 是否完全相同（共享布局生效的判据）。
    pub diff_shared_transform: bool,
    /// 两栏各自的渲染节点数。
    pub diff_node_counts: Vec<usize>,
    /// 各类差异状态元素的数量。
    pub diff_status_counts: DiffStatusCounts,
    /// diff 界面文本片段。
    pub diff_text_excerpt: String,
    /// diff 链路抛出的错误。
    pub diff_error: Option<String>,
    /// 渲染管线各阶段耗时（毫秒），由前端 `perf.ts` 采集。
    ///
    /// 打开一个大模型要几秒，但"几秒花在哪"决定了优化方向：建 DOM、量文本、
    /// dagre 布局、还是更新 transform，四者量级差很多。这条把真实数字带出来。
    pub perf_spans: Vec<PerfSpan>,
    /// 各阶段耗时合计（毫秒）。
    pub perf_total_ms: f64,
    /// `NetronGraph` 的 effect 实际跑了多少次。一次打开却出现两趟
    /// `build → fonts → measure`，只可能是组件被重挂载了，而不是管线慢。
    pub graph_effect_runs: i64,
    /// `open_model` IPC 往返耗时（毫秒）：Rust 解析 + 序列化 + 过桥。
    pub open_ipc_ms: f64,
    /// 从触发打开到第一个节点真的出现在 DOM 里的耗时（毫秒），用 rAF 轮询测得。
    /// 这才是用户感知的"打开"；`open_elapsed_ms` 是它再加上一段观察等待。
    pub open_graph_visible_ms: f64,
    /// 从触发打开到 opening view 落到滚动位置上的耗时（毫秒）。
    pub open_elapsed_ms: f64,
    /// 连续拖动 40 帧的逐帧间隔（毫秒）。卡顿是帧率问题，不是单次调用问题：
    /// 只有连续派发 pointermove 才能看出每帧是否掉到 60fps 以下。
    pub drag_frame_ms: Vec<f64>,
    /// 拖动期间的中位帧间隔。
    pub drag_median_frame_ms: f64,
    /// 拖动期间的最差帧间隔。
    pub drag_worst_frame_ms: f64,
    /// 拖动帧率（由中位帧间隔换算）。
    pub drag_fps: f64,
    /// LOD 归因实验：依次隐藏边/文本再量帧率，定位是哪个图层在吃帧时间。
    pub drag_lod: Vec<DragLodSample>,
    pub cull_probe: String,
    /// 打开后的视口读数（滚动偏移 + canvas CSS 尺寸 + 由两者反算的缩放）。
    pub rendered_viewport: Option<ViewportSnapshot>,
    /// 滚轮缩放后根 `<g>` 的 transform 是否**未**变化（重构的正面证据：视口不再
    /// 写进图根 transform，而是走滚动容器 + canvas 尺寸）。
    pub interaction_origin_transform_stable: bool,
    /// 拖动帧耗时的对照采样：第一项是重构后的真实拖动，其余为归因实验。
    pub drag_after_refactor: Vec<DragLodSample>,
}

/// 一次视口读数。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportSnapshot {
    /// 当前缩放（canvas CSS 宽 / viewBox 自然宽）。
    pub scale: f64,
    /// canvas 的 CSS 像素宽高。
    pub canvas_width: f64,
    pub canvas_height: f64,
    /// 宿主滚动容器的偏移。
    pub scroll_left: f64,
    pub scroll_top: f64,
    /// 两个方向是否真的可滚（false 说明内容被 fit 进了视口）。
    pub scrollable_x: bool,
    pub scrollable_y: bool,
    /// 宿主可见尺寸。
    pub client_width: f64,
    pub client_height: f64,
}

/// 一次 LOD 归因采样。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DragLodSample {
    /// 实验名，如 `全部可见` / `隐藏边`。
    pub name: String,
    /// 中位帧间隔（毫秒）。
    pub median_ms: f64,
    /// 最差帧间隔（毫秒）。
    pub worst_ms: f64,
    /// 由中位间隔换算的帧率。
    pub fps: f64,
}

/// 一个渲染阶段耗时。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PerfSpan {
    /// 阶段名，如 `build` / `measure` / `layout` / `update`。
    pub name: String,
    /// 耗时（毫秒）。
    pub ms: f64,
    /// 该阶段的补充事实（节点数、边数等），用于解释 `ms`。
    pub meta: Option<serde_json::Value>,
    /// 该阶段属于第几次 `resetSpans()`。React StrictMode 双挂载会让两条渲染
    /// 管线交错，只有这个序号能区分"一次渲染量了两遍"和"两次渲染各量一遍"。
    pub epoch: Option<u32>,
}

/// diff 状态元素计数。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffStatusCounts {
    /// 新增节点数。
    pub added: usize,
    /// 删除节点数。
    pub removed: usize,
    /// 变化节点数。
    pub changed: usize,
}

/// 渲染器依赖的浏览器原语。
///
/// 这几项在 WebKit 和 Chromium 上行为可能不同，而 headless Chrome 的验证
/// 覆盖不到 WebKit —— 所以必须在真实窗口里量一次。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Primitives {
    /// 是否支持 `ResizeObserver`（自适应大小的基础）。
    pub resize_observer: bool,
    /// `document.fonts.ready` 是否存在且已 resolve。
    pub fonts_ready: bool,
    /// 对**已渲染**的 `<text>` 调 `getBBox()` 得到的宽度；14 是"未渲染"的假值。
    pub text_bbox_width: f64,
    /// 对 `<svg>` 调 `getScreenCTM()` 是否非空（坐标换算的基础）。
    pub screen_ctm: bool,
    /// 设备像素比。
    pub device_pixel_ratio: f64,
}

/// 把页面状态写到 `LOOM_SELFCHECK_OUT` 指定的文件。
///
/// 没有设环境变量时返回错误 —— 这条命令只服务于自检，正常构建里不该被调用。
#[tauri::command]
pub fn selfcheck_report(report: serde_json::Value) -> Result<(), String> {
    let Ok(path) = std::env::var("LOOM_SELFCHECK_OUT") else {
        return Err("selfcheck is not enabled (LOOM_SELFCHECK_OUT unset)".to_owned());
    };
    eprintln!("[selfcheck] report received, writing {path}");
    // 反序列化失败时把原始值落盘：Tauri 在命令体执行前就会拒绝，之前这里
    // 只能看到"脚本注入了但永远没有报告"，完全看不出是哪个字段对不上。
    let report: SelfCheckReport = match SelfCheckReport::deserialize(&report) {
        Ok(report) => report,
        Err(error) => {
            let raw = PathBuf::from(&path).with_extension("raw.json");
            let _ = std::fs::write(
                &raw,
                serde_json::to_string_pretty(&report).unwrap_or_default(),
            );
            eprintln!("[selfcheck] DESERIALIZE FAILED: {error} (raw json at {raw:?})");
            return Err(error.to_string());
        }
    };
    let json = serde_json::to_string_pretty(&report).map_err(|error| error.to_string())?;
    std::fs::write(PathBuf::from(&path), &json).map_err(|error| error.to_string())?;
    // 同时打到 stderr，CI 里没有文件系统也能看到。
    eprintln!("[selfcheck] {json}");
    Ok(())
}

/// 自检进度探针：让注入脚本在关键里程碑上报进度。
///
/// 存在的理由：`window.eval` 里的 async IIFE 一旦在某个 await 上卡住，WebKit
/// 不会把任何异常回传给 Rust —— 之前只能看到"脚本注入成功但报告永远不来"，
/// 完全无法定位卡在哪一步。这个命令只写 stderr，不落盘。
#[tauri::command]
pub fn selfcheck_stage(stage: String) {
    eprintln!("[selfcheck] stage: {stage}");
}

/// 编译时嵌入页面采集脚本，保持自检无需额外运行时文件。
pub const SELFCHECK_SCRIPT: &str = include_str!("selfcheck.js");

/// 若设置了 `LOOM_SELFCHECK_OUT`，在窗口加载后注入自检脚本。
///
/// 用固定延迟而不是 page-load 事件：Tauri 的 load 事件可能在 React 首次
/// 提交之前触发，那时 body 还是空的，采出来的结论没有意义。
pub fn install_if_enabled(app: &tauri::AppHandle) {
    use tauri::Manager;

    if std::env::var("LOOM_SELFCHECK_OUT").is_err() {
        return;
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        // 固定 sleep(5s) 曾经够用，但页面一旦加载慢于 5s，eval 就落在导航前的
        // 旧 document 上并被整页替换丢掉 —— 现象是"注入成功、报告永远不来"。
        // 所以改成轮询注入：每 2s 试一次，脚本自带门闩防重复启动。
        let verbose = std::env::var("LOOM_SELFCHECK_VERBOSE").is_ok();
        let mut script = String::new();
        for key in [
            "LOOM_SELFCHECK_MODEL",
            "LOOM_SELFCHECK_DIFF_LEFT",
            "LOOM_SELFCHECK_DIFF_RIGHT",
        ] {
            if let Ok(path) = std::env::var(key) {
                let value = serde_json::Value::String(path);
                script.push_str(&format!("window.__{key}__ = {value};\n"));
            }
        }
        script.push_str(SELFCHECK_SCRIPT);
        for _attempt in 0..40 {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let Some(window) = handle.get_webview_window("main") else {
                continue;
            };
            // 关键：WebKit 在窗口从未真正显示时可能根本不去加载页面
            // （`window.url()` 为 Err、eval 静默丢弃）。自检必须自己把窗口
            // 拉起来，否则测到的是"未加载"，不是产品行为。
            let _ = window.show();
            let _ = window.set_focus();
            if verbose {
                eprintln!(
                    "[selfcheck] window visible={:?} minimized={:?} focused={:?} url_err={:?} pos={:?} size={:?} scale={:?}",
                    window.is_visible().ok(),
                    window.is_minimized().ok(),
                    window.is_focused().ok(),
                    window.url().err().map(|e| e.to_string()),
                    window.outer_position().ok().map(|p| (p.x, p.y)),
                    window.inner_size().ok().map(|s| (s.width, s.height)),
                    window.scale_factor().ok()
                );
            }
            // 诊断：确认 eval 真的在活着的页面里执行。同步 throw 会让 eval 返回
            // Err（WebKit 的 evaluateJavaScript 语义），这比 async IIFE 里的静默
            // reject 更能说明"页面到底活着没有"。
            if verbose {
                let probe_throw = window.eval("(function(){ throw new Error('eval-alive'); })()");
                eprintln!(
                    "[selfcheck] eval alive={:?}",
                    probe_throw.err().map(|e| e.to_string())
                );
            }
            match window.eval(&script) {
                Ok(_) => eprintln!("[selfcheck] script injected"),
                Err(error) => eprintln!("[selfcheck] injection failed: {error}"),
            }
        }
    });
}
