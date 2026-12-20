# 图布局与桌面自检

[NetronGraph.tsx](../../client/src/netron-render/NetronGraph.tsx) 管理图的挂载与清理，[core.ts](../../client/src/netron-render/core.ts) 调用 Netron 绘制 SVG。测量文字时，SVG 要挂在文档中，等字体加载和浏览器完成排版；`display: none` 会使 `getBBox()` 的结果不可靠。双图的 SVG 箭头 ID 必须通过 `isolateMarkers()` 隔离，否则一侧可能引用另一侧的标记。

[双图布局](../../client/src/netron-render/sharedLayout.ts)合并两侧的节点和边，配对节点的宽和高分别取两侧最大值，只计算一次 Dagre 布局。两侧共用坐标和边界，并[同步缩放与滚动偏移](../../client/src/netron-render/viewportSync.ts)。大图的 Dagre 计算可交给 [Web Worker](../../client/src/netron-render/layoutWorker.ts)，SVG 测量和绘制仍在 WebView 主线程。

## 算子配色

[category.rs](../../crates/loom-view/src/category.rs) 按 Netron 元数据维护常见算子的类别，[grapher.css](../../client/src/netron-render/netron/grapher.css) 提供对应颜色；未归类的算子使用中性样式。Loom 的[差异样式](../../client/src/netron-render/styles.css)在 Netron 样式之后加载。

## 桌面自检

先在 `client/` 运行 `pnpm tauri build --no-bundle` 生成桌面程序。回到仓库根目录，在图形会话中启动对比自检：

```sh
LOOM_SELFCHECK_OUT="${TMPDIR:-/tmp}/loom-diff.json" \
LOOM_SELFCHECK_DIFF_LEFT="$PWD/example/mini-resnet-332.onnx" \
LOOM_SELFCHECK_DIFF_RIGHT="$PWD/example/mini-resnet-332-modified.onnx" \
  ./target/release/loom
```

Windows PowerShell 使用相同的环境变量：

```powershell
$env:LOOM_SELFCHECK_OUT = Join-Path $env:TEMP 'loom-diff.json'
$env:LOOM_SELFCHECK_DIFF_LEFT = (Resolve-Path 'example/mini-resnet-332.onnx').Path
$env:LOOM_SELFCHECK_DIFF_RIGHT = (Resolve-Path 'example/mini-resnet-332-modified.onnx').Path
try { & .\target\release\loom.exe }
finally { Remove-Item Env:LOOM_SELFCHECK_OUT, Env:LOOM_SELFCHECK_DIFF_LEFT, Env:LOOM_SELFCHECK_DIFF_RIGHT }
```

- 双图：`diffError` 为 `null`，`diffPaneCount` 为 `2`，`diffSharedTransform` 为 `true`（两侧缩放、画布宽度和滚动偏移一致）。
- 单图：把两个 `LOOM_SELFCHECK_DIFF_*` 换成指向示例模型的 `LOOM_SELFCHECK_MODEL`。检查 `renderedError` 为 `null`，`renderedNodeCount` 和 `renderedEdgeCount` 大于 0，`ipcDetailOk` 为 `true`。

程序写出 JSON 后需手动关闭窗口。没有报告时，设置 `LOOM_SELFCHECK_VERBOSE=1` 并查看终端日志；实现见[自检脚本](../../client/src-tauri/src/selfcheck.js)。
