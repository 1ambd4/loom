# 双图布局与窗口自检

Loom 使用仓库内的 [Netron 渲染代码](../../client/src/netron-render/netron/) 绘制 SVG。[NetronGraph.tsx](../../client/src/netron-render/NetronGraph.tsx) 管理挂载与清理，[core.ts](../../client/src/netron-render/core.ts) 负责测量节点、布局和更新 SVG。

## 两张图如何对齐

两块实际展示的 SVG 画布各测量一次。[sharedLayout.ts](../../client/src/netron-render/sharedLayout.ts) 按共享 ID 合并节点和边，同一个节点取两边较大的宽高，再交给 Dagre 计算一次布局。单图达到 1,000 个节点、或双图的绘制节点总数达到 1,000 时，[布局计算](../../client/src/netron-render/layoutWorker.ts)交给 Web Worker；SVG 测量和绘制仍在 WebView 主线程。两栏使用相同的坐标和并集边界。只共享坐标仍可能错位，例如右图多了一条分支，分别按各自边界适应窗口会得到不同的缩放比例。

[viewportSync.ts](../../client/src/netron-render/viewportSync.ts) 同步视口。排查错位时，先比较两栏的缩放比例、画布宽度和滚动偏移，再检查具体节点的共享 ID 和坐标。

## 常见渲染问题

| 现象 | 检查位置 |
| --- | --- |
| 节点太小、标签重叠 | 测量时 SVG 要挂在文档中，等字体加载和浏览器排版完成后再读 `getBBox()`。临时隐藏可使用 `visibility: hidden`，避免 `display: none`。 |
| 连线缺失或布局报错 | 布局前设置 `graph.options.direction`，构建边时填写 `edge.v` 和 `edge.w`。 |
| 重开模型后出现重复节点 | `graph.build()` 会追加内容。传入当前 SVG 的 `origin`，卸载时清理旧图及事件监听器。 |
| 右图箭头沿用左图颜色 | SVG 的 `url(#id)` 在整个文档中解析。检查 `isolateMarkers()` 是否同时更新了标记 ID 和样式引用。 |
| 差异颜色被覆盖 | 先加载 `grapher.css`，再加载 [styles.css](../../client/src/netron-render/styles.css)。检查节点和边的差异类名与选择器优先级。 |

下图是双栏箭头隔离实验。左右箭头分别使用红色和蓝色，便于发现跨图引用。

![左右两图的箭头颜色互相独立](images/netron-dual-isolated.png)

## 算子配色

[category.rs](../../crates/loom-view/src/category.rs) 根据 Netron 的 `onnx-metadata.json` 整理常用算子的类别，例如 `Conv` 对应 `Layer`，`Relu` 对应 `Activation`。前端将类别转为小写并拼入 `node-item-type-*` 类名。未映射的算子使用中性样式。新增类别时同时检查 [grapher.css](../../client/src/netron-render/netron/grapher.css) 中是否有对应规则。

## 在桌面窗口中验证

先在 `client/` 运行 `pnpm test:unit` 和 `pnpm build`。要检查实际 WebView 的字体测量、SVG 和滚动事件，可从仓库根目录运行下面的 Bash 命令。示例使用默认构建目录，报告写入系统临时目录。

```bash
LOOM_SELFCHECK_OUT="${TMPDIR:-/tmp}/loom-single.json" \
LOOM_SELFCHECK_MODEL="$PWD/example/mini-resnet-332.onnx" \
  ./target/release/loom

LOOM_SELFCHECK_OUT="${TMPDIR:-/tmp}/loom-diff.json" \
LOOM_SELFCHECK_DIFF_LEFT="$PWD/example/mini-resnet-332.onnx" \
LOOM_SELFCHECK_DIFF_RIGHT="$PWD/example/mini-resnet-332-modified.onnx" \
  ./target/release/loom
```

Windows 下可在仓库根目录用 PowerShell 运行双图自检：

```powershell
$env:LOOM_SELFCHECK_OUT = Join-Path $env:TEMP 'loom-diff.json'
$env:LOOM_SELFCHECK_DIFF_LEFT = (Resolve-Path 'example/mini-resnet-332.onnx').Path
$env:LOOM_SELFCHECK_DIFF_RIGHT = (Resolve-Path 'example/mini-resnet-332-modified.onnx').Path
try {
    & .\target\release\loom.exe
} finally {
    Remove-Item Env:LOOM_SELFCHECK_OUT, Env:LOOM_SELFCHECK_DIFF_LEFT, Env:LOOM_SELFCHECK_DIFF_RIGHT
}
```

[自检脚本](../../client/src-tauri/src/selfcheck.js) 采集页面状态，[桌面端](../../client/src-tauri/src/selfcheck.rs) 将结果写入 JSON。单图检查 `renderedError`、`renderedNodeCount` 和 `renderedEdgeCount`，`ipcViewBytes` 和 `ipcDetailOk` 分别记录首屏数据体积及按需详情是否正常。双图检查 `diffError`、`diffNodeCounts` 和 `diffStatusCounts`；`diffIpcMs` 和 `diffVisibleMs` 分别是两侧数据返回及两侧画布准备好的耗时。当两栏缩放比例、画布宽度与滚动偏移一致时，`diffSharedTransform` 为真。若未生成报告，设置 `LOOM_SELFCHECK_VERBOSE=1` 后重试并查看启动日志。
