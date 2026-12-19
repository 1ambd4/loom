import { StrictMode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "@/App";
import type { ModelRef } from "@/lib/api";
import type { DiffView, GraphView, NodeDetail, ProfileTrace, TraceEvent } from "@/types/loom";

// jsdom 没有 Tauri IPC 和原生文件对话框，测试在边界处提供响应。
const openDialog = vi.fn();
const openModel = vi.fn();
const diffModels = vi.fn();
const readProfile = vi.fn();
const readNode = vi.fn<(model: ModelRef, id: string) => Promise<NodeDetail>>();
let currentView: GraphView<NodeDetail> | DiffView<NodeDetail> | undefined;
type NativeDropPayload =
  | { type: "enter" | "drop"; paths: string[]; position: { x: number; y: number } }
  | { type: "over"; position: { x: number; y: number } }
  | { type: "leave" };
let nativeDropHandler: ((event: { payload: NativeDropPayload }) => void) | undefined;
const unlistenNativeDrop = vi.fn();
const onDragDropEvent = vi.fn(
  (handler: (event: { payload: NativeDropPayload }) => void) => {
    nativeDropHandler = handler;
    return Promise.resolve(unlistenNativeDrop);
  },
);

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: () => openDialog() }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return {
    ...actual,
    invoke: (command: string, args?: Record<string, unknown>) =>
      command === "read_profile"
        ? readProfile(args?.path)
        : actual.invoke(command, args),
  };
});
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent }),
}));
// `layoutUnion` 是「diff 两侧共享布局」的落点。这里包一层但不改行为：
// 单模型路径仍然走真实实现，只有 diff 用例会去断言它被调用过。
const layoutUnionCalls: unknown[][] = [];
const measureCalls: HTMLElement[] = [];
vi.mock("@/netron-render/core", async () => {
  const actual = await vi.importActual<typeof import("@/netron-render/core")>(
    "@/netron-render/core",
  );
  return {
    ...actual,
    buildAndMeasure: (...args: Parameters<typeof actual.buildAndMeasure>) => {
      measureCalls.push(args[1]);
      return actual.buildAndMeasure(...args);
    },
    layoutUnion: (...args: unknown[]) => {
      layoutUnionCalls.push(args);
      return (actual.layoutUnion as (...a: unknown[]) => unknown)(...args);
    },
  };
});

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    openModel: async (path: string) => {
      const view: GraphView<NodeDetail> = await openModel(path);
      currentView = view;
      return { ...view, session: 1, nodes: summaryNodes(view) };
    },
    diffModels: async (left: string, right: string) => {
      const view: DiffView<NodeDetail> = await diffModels(left, right);
      currentView = view;
      return { ...view, session: 1, left: { ...view.left, nodes: summaryNodes(view.left) }, right: { ...view.right, nodes: summaryNodes(view.right) } };
    },
    nodeDetail: (ref: ModelRef, id: string) => readNode(ref, id),
  };
});

function summaryNodes(view: GraphView<NodeDetail>) {
  return view.nodes.map(({ detail: { name, op_type }, ...node }) => ({ ...node, detail: { name, op_type } }));
}

/** 最小可用的单模型视图；只填 UI 会真正读到的字段。 */
function fakeGraphView(fileName: string): GraphView<NodeDetail> {
  return {
    meta: {
      path: `/tmp/${fileName}`,
      file_name: fileName,
      size: 1024,
      ir_version: 8,
      model_version: 1,
      producer: "test",
      producer_version: "1.0",
      domain: "",
      doc_string: "",
      metadata: [],
      opsets: [{ domain: "", display_domain: "ai.onnx", version: 17 }],
      function_count: 0,
      graph_name: "main",
    },
    graph: { name: "main", doc_string: "", metadata: [], issue_count: 0 },
    nodes: [
      {
        id: "n0",
        label: "Relu",
        category: "activation",
        args: [],
        // 常量输入 chip：工作区 必须原样透传到渲染层。
        chips: [["W", "〈3×3×1×1〉"]],
        status: "same",
        kind: "operator",
        detail: {
          kind: "operator",
          op_id: "ai.onnx::Relu",
          op_type: "Relu",
          domain: "ai.onnx",
          name: "relu_0",
          overload: "",
          doc_string: "",
          inputs: [
            {
              id: "v0",
              name: "x",
              ty: "float32[1, 3]",
              initializer: null,
              is_graph_input: true,
              is_graph_output: false,
            },
          ],
          outputs: [],
          attributes: [],
          subgraph_count: 0,
          metadata: [],
          input_shapes: [],
          output_shapes: [],
        },
      },
    ],
    edges: [],
    inputs: [],
    outputs: [],
    issues: [],
    stats: {
      nodes: 1,
      virtual_nodes: 0,
      edges: 0,
      initializers: 0,
      subgraphs: 0,
    },
  };
}

/**
 * 最小可用的 diff 视图：左侧一个算子、右侧一个算子，配一条边。
 *
 * 与单模型视图共用卡片结构，只覆盖 diff 专属字段（`summary` / `changes`）。
 */
function fakeDiffView(): DiffView<NodeDetail> {
  const left = fakeGraphView("left.onnx");
  const right = fakeGraphView("right.onnx");
  // 让两侧节点集合**真的不同**：右侧多一个 n1。共享布局必须在并集上跑，
  // 若只拿一侧的节点去布局，另一侧的 added 节点会没有坐标。
  const added = structuredClone(right.nodes[0]);
  added.id = "n1";
  added.label = "Add";
  added.status = "added";
  right.nodes = [...right.nodes, added];
  right.stats = { ...right.stats, nodes: 2 };
  return {
    left,
    right,
    summary: {
      same: 0,
      changed: 1,
      removed: 0,
      added: 0,
      removed_values: 0,
      added_values: 0,
      empty: false,
      graph_issues: 0,
      inputs: [],
      outputs: [],
      meta_notes: [],
      uncompared: [],
    },
    changes: [
      {
        id: "n0",
        method: "local",
        left: "n0",
        right: "n0",
        op_type_changed: false,
        left_op: "Relu",
        right_op: "Relu",
        input_count_changed: false,
        output_count_changed: false,
        attributes: [{ name: "alpha", left: "1", right: "2" }],
        inputs: [],
      },
    ],
    weights: [],
    functions: [],
  };
}

/**
 * 工具栏里的按钮。
 *
 * 不能直接用 `getByText("打开模型")`：空状态的行动按钮文字相同，会命中两个。
 * 用 `role=toolbar` 限定范围，顺带也验证了工具栏的可访问性语义没被破坏。
 */
function toolbarButton(name: string): HTMLElement {
  return within(screen.getByRole("toolbar")).getByRole("button", { name });
}

function enableNativeDrop(): void {
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
}

async function emitNativeDrop(payload: NativeDropPayload): Promise<void> {
  await waitFor(() => expect(nativeDropHandler).toBeTypeOf("function"));
  await act(async () => {
    nativeDropHandler?.({ payload });
    await Promise.resolve();
  });
}

describe("App", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    openDialog.mockReset();
    openModel.mockReset();
    diffModels.mockReset();
    readProfile.mockReset();
    currentView = undefined;
    readNode.mockReset();
    readNode.mockImplementation(async ({ side }, id) => {
      const graph = currentView && ("left" in currentView ? currentView[side] : currentView);
      const node = graph?.nodes.find((entry) => entry.id === id);
      if (!node) throw Error("fixture missing node");
      return node.detail;
    });
    nativeDropHandler = undefined;
    layoutUnionCalls.length = 0;
    measureCalls.length = 0;
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it("switches an open comparison to English and remembers the choice", async () => {
    const view = fakeDiffView();
    view.right.nodes[1].weightStatus = ["changed"];
    view.summary.meta_notes = [
      { kind: "opset", name: "ai.onnx", left: "17", right: "18" },
    ];
    openDialog.mockResolvedValueOnce(view.left.meta.path).mockResolvedValueOnce(view.right.meta.path);
    diffModels.mockResolvedValueOnce(view);

    const { unmount } = render(<App />);
    fireEvent.click(toolbarButton("对比模型"));
    fireEvent.click(await screen.findByText("模型信息差异"));
    const metadata = screen.getByText(/opset 版本不同/).closest("details");
    expect(metadata?.open).toBe(true);

    const weightSelector = ".netron-graph .weight-changed title";
    const nodeSelector = ".netron-graph .diff-added > title";
    await waitFor(() => expect(document.querySelector(weightSelector)).toHaveTextContent("权重变化 · W"));
    const nodeTitle = document.querySelector(nodeSelector);
    expect(nodeTitle).toHaveTextContent("新增 · Add");

    fireEvent.click(toolbarButton("设置"));
    fireEvent.change(screen.getByRole("combobox", { name: "语言" }), { target: { value: "en" } });

    expect(screen.getByRole("dialog", { name: "Settings" })).toBeVisible();
    expect(toolbarButton("Compare models")).toBeVisible();
    expect(screen.getByText("Opset version changed: ai.onnx · 17 → 18").closest("details")).toBe(metadata);
    expect(metadata?.open).toBe(true);
    expect(document.querySelector(weightSelector)).toHaveTextContent("Changed weight · W");
    expect(document.querySelector(nodeSelector)).toBe(nodeTitle);
    expect(nodeTitle).toHaveTextContent("Added · Add");
    expect(diffModels).toHaveBeenCalledTimes(1);
    expect(document.documentElement.lang).toBe("en");

    unmount();
    render(<App />);
    expect(toolbarButton("Open model")).toBeVisible();
    fireEvent.click(toolbarButton("Settings"));
    const language = screen.getByRole("combobox", { name: "Language" });
    expect(language).toHaveValue("en");
    fireEvent.change(language, { target: { value: "zh-CN" } });
    expect(toolbarButton("打开模型")).toBeVisible();
    expect(document.documentElement.lang).toBe("zh-CN");
  });

  it("在同一张图上导入 profile、定位热点并查看单次推理事件", async () => {
    const model = fakeGraphView("optimized.onnx");
    openDialog
      .mockResolvedValueOnce(model.meta.path)
      .mockResolvedValueOnce("C:\\recordings\\sample.json");
    openModel.mockResolvedValueOnce(model);
    const timed = (
      id: number,
      name: string,
      cat: string,
      ts: number,
      dur: number,
      args = {},
    ): TraceEvent => ({ id, name, cat, pid: 1, tid: 2, ts, dur, args });
    readProfile.mockResolvedValueOnce({
      ignored: 1,
      events: [
        timed(1, "relu_0_kernel_time", "Node", 1010, 700, {
          op_name: "Relu",
          node_index: "997",
          provider: "CPUExecutionProvider",
        }),
        timed(2, "model_run", "Session", 1000, 1000),
        timed(3, "relu_0_kernel_time", "Node", 3010, 300, { op_name: "Relu" }),
        timed(4, "model_run", "Session", 3000, 600),
        timed(5, "relu_0_fence_after", "Node", 3710, 20),
      ],
    } satisfies ProfileTrace);
    render(<App />);
    fireEvent.click(toolbarButton("打开模型"));
    await screen.findByRole("button", { name: "性能剖析" });
    await waitFor(() =>
      expect(document.querySelector('g[data-node-id="n0"]')).not.toBeNull(),
    );
    const graph = document.querySelector(".netron-graph svg");
    fireEvent.click(screen.getByRole("button", { name: "性能剖析" }));
    fireEvent.click(screen.getByRole("button", { name: "导入 Profile" }));
    await screen.findByText(
      "关联 2 / 2 次算子调用 · 1 个图节点。耗时合计可能包含重叠执行。",
    );
    expect(readProfile).toHaveBeenCalledWith("C:\\recordings\\sample.json");
    expect(screen.getByText("跳过 1 条没有完整耗时的记录。")).toBeVisible();
    await waitFor(() =>
      expect(
        document.querySelector('g[data-node-id="n0"] .perf-mark text'),
      ).toHaveTextContent("1 ms"),
    );
    expect(document.querySelector(".netron-graph svg")).toBe(graph);
    fireEvent.click(screen.getByRole("button", { name: /1\. relu_0/ }));
    expect(screen.getByText("调用记录 · 2 次")).toBeInTheDocument();
    expect(document.querySelector('g[data-node-id="n0"]')).toHaveClass(
      "diff-focused",
    );
    fireEvent.click(screen.getByRole("button", { name: "时间线" }));
    fireEvent.click(screen.getByRole("button", { name: "推理 #2 · 600 µs" }));
    const scope = screen.getByRole("combobox", { name: "推理范围" });
    expect(scope).toHaveDisplayValue("推理 #2 · 600 µs");
    fireEvent.click(
      screen.getByRole("button", { name: "relu_0_kernel_time · 300 µs" }),
    );
    expect(
      screen.getByRole("heading", { name: "事件详情" }),
    ).toBeInTheDocument();

    // Cancelling a replacement leaves the mounted graph and imported run alone.
    fireEvent.click(toolbarButton("放大"));
    const zoom = toolbarButton("重置缩放").textContent;
    openDialog.mockResolvedValueOnce(null);
    await act(async () => fireEvent.click(toolbarButton("打开模型")));
    expect(document.querySelector(".netron-graph svg")).toBe(graph);
    expect(toolbarButton("重置缩放")).toHaveTextContent(zoom!);
    expect(scope).toHaveDisplayValue("推理 #2 · 600 µs");
    expect(screen.getByRole("heading", { name: "事件详情" })).toBeVisible();
    expect(openModel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "查看模型" }));
    expect(document.querySelector(".perf-overlay")).not.toBeInTheDocument();
    expect(document.querySelector('g[data-node-id="n0"]')).toHaveClass(
      "diff-focused",
    );
    fireEvent.click(screen.getByRole("button", { name: "性能剖析" }));
    expect(screen.getByText("sample.json")).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "推理范围" }),
    ).toHaveDisplayValue("推理 #2 · 600 µs");
    expect(document.querySelector(".netron-graph svg")).toBe(graph);
  });

  it("显示 Rust 返回的 trace 格式错误", async () => {
    const model = fakeGraphView("model.onnx");
    openDialog
      .mockResolvedValueOnce(model.meta.path)
      .mockResolvedValueOnce("/tmp/wrong.json");
    openModel.mockResolvedValueOnce(model);
    readProfile.mockRejectedValueOnce({
      kind: "malformed",
      code: "invalidTrace",
      message:
        "expected an array of trace events or an object with a traceEvents array",
    });

    render(<App />);
    fireEvent.click(toolbarButton("打开模型"));
    fireEvent.click(await screen.findByRole("button", { name: "性能剖析" }));
    fireEvent.click(screen.getByRole("button", { name: "导入 Profile" }));

    expect(
      await screen.findByText("需要 ORT 事件数组或带有 traceEvents 的 JSON 文件。"),
    ).toBeVisible();
  });

  it("欢迎页提供打开与对比入口", () => {
    render(<App />);
    expect(screen.queryByText("还没有打开模型")).not.toBeInTheDocument();
    expect(screen.queryByText(/选择一个 .onnx 文件/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "打开模型" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "对比模型" })).toHaveLength(2);
  });

  it("拖入一个 ONNX 文件时显示接收反馈并直接打开", async () => {
    enableNativeDrop();
    const path = "C:\\models\\dropped.ONNX";
    const view = fakeGraphView("dropped.ONNX");
    view.meta.path = path;
    openModel.mockResolvedValue(view);
    render(<App />);

    await emitNativeDrop({
      type: "enter",
      paths: [path],
      position: { x: 100, y: 100 },
    });
    expect(screen.getByRole("heading", { name: "松开以打开模型" })).toBeVisible();
    expect(screen.getByText("dropped.ONNX")).toBeVisible();

    await emitNativeDrop({
      type: "drop",
      paths: [path],
      position: { x: 100, y: 100 },
    });
    await waitFor(() => expect(openModel).toHaveBeenCalledWith(path));
    expect(openDialog).not.toHaveBeenCalled();
    expect(await screen.findAllByTitle(path)).not.toHaveLength(0);
    expect(
      screen.queryByRole("heading", { name: "松开以打开模型" }),
    ).not.toBeInTheDocument();
  });

  it("拖入两个 ONNX 文件时按顺序进入模型对比", async () => {
    enableNativeDrop();
    const paths = ["C:\\models\\left.onnx", "C:\\models\\right.onnx"];
    diffModels.mockResolvedValue(fakeDiffView());
    render(<App />);

    await emitNativeDrop({
      type: "enter",
      paths,
      position: { x: 120, y: 80 },
    });
    expect(
      screen.getByRole("heading", { name: "松开以对比两个模型" }),
    ).toBeVisible();
    await emitNativeDrop({
      type: "drop",
      paths,
      position: { x: 120, y: 80 },
    });

    await waitFor(() => expect(diffModels).toHaveBeenCalledWith(paths[0], paths[1]));
    expect(openDialog).not.toHaveBeenCalled();
    expect(await screen.findByText("left.onnx")).toBeInTheDocument();
    expect(screen.getByText("right.onnx")).toBeInTheDocument();
  });

  it("拒绝非 ONNX 拖放并保留当前模型", async () => {
    enableNativeDrop();
    const modelPath = "C:\\models\\current.onnx";
    const view = fakeGraphView("current.onnx");
    view.meta.path = modelPath;
    openModel.mockResolvedValue(view);
    render(<App />);

    await emitNativeDrop({
      type: "drop",
      paths: [modelPath],
      position: { x: 10, y: 10 },
    });
    expect(await screen.findAllByTitle(modelPath)).not.toHaveLength(0);

    await emitNativeDrop({
      type: "enter",
      paths: ["C:\\models\\notes.txt"],
      position: { x: 20, y: 20 },
    });
    expect(screen.getByRole("heading", { name: "无法接收这些文件" })).toBeVisible();
    await emitNativeDrop({
      type: "drop",
      paths: ["C:\\models\\notes.txt"],
      position: { x: 20, y: 20 },
    });

    expect(screen.getByText("无法打开拖入的文件")).toBeVisible();
    expect(screen.getByText("只能拖入 .onnx 文件。")).toBeVisible();
    expect(screen.getAllByTitle(modelPath)).not.toHaveLength(0);
    expect(openModel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "关闭拖放提示" }));
    expect(screen.queryByText("无法打开拖入的文件")).not.toBeInTheDocument();
  });

  it("收起侧栏保留图与搜索状态，Ctrl+F 再展开并聚焦", async () => {
    const view = fakeGraphView("a.onnx");
    openDialog.mockResolvedValue(view.meta.path);
    openModel.mockResolvedValue(view);
    render(<App />);
    fireEvent.click(toolbarButton("打开模型"));
    const separator = await screen.findByRole("separator");
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    const graph = document.querySelector(".netron-graph");
    fireEvent.click(toolbarButton("搜索节点"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "relu" } });
    fireEvent.click(toolbarButton("收起侧栏"));
    expect(screen.queryByRole("separator")).toBeNull();
    expect(toolbarButton("展开侧栏")).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(screen.getByRole("separator")).toHaveAttribute("aria-valuenow", "336");
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveValue("relu");
    expect(document.querySelector(".netron-graph")).toBe(graph);
  });

  it("Ctrl+F 按节点名搜索，优先精确匹配并定位选中的节点", async () => {
    const view = fakeGraphView("a.onnx");
    const name = "/visual/conv1/Reshape_1";
    const second = structuredClone(view.nodes[0]);
    second.id = "n1";
    second.detail.name = name;
    view.nodes[0].detail.name = name + "0";
    view.nodes.push(second);
    openDialog.mockResolvedValue(view.meta.path);
    openModel.mockResolvedValue(view);
    render(<App />);
    expect(toolbarButton("搜索节点")).toBeDisabled();
    fireEvent.click(toolbarButton("打开模型"));
    await waitFor(() => expect(toolbarButton("搜索节点")).toBeEnabled());
    expect(fireEvent.keyDown(window, { ctrlKey: true, key: "f" })).toBe(false);
    const input = screen.getByRole("textbox", { name: "搜索节点名称" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "absent" } });
    expect(screen.getByText("未找到匹配的节点")).toBeVisible();
    fireEvent.change(input, { target: { value: name.toLowerCase() } });
    expect(screen.getByTitle(name)).toHaveAttribute("aria-current", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    const focused = () => document.querySelector("g.node.diff-focused");
    await waitFor(() => expect(focused()).toHaveAttribute("data-node-id", "n1"));
    const graph = document.querySelector<HTMLElement>(".netron-graph")!;
    await waitFor(() => expect(graph.scrollLeft + graph.scrollTop).toBeGreaterThan(0));
    const position = [graph.scrollLeft, graph.scrollTop];
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(focused()).toHaveAttribute("data-node-id", "n0");
    expect([graph.scrollLeft, graph.scrollTop]).not.toEqual(position);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).not.toBeInTheDocument();
    expect(screen.getByText(name + "0")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "模型概览" }));
    expect(screen.getByText("model_version")).toBeVisible();
    expect(focused()).toBeNull();
  });

  it("对比模式搜索合并相同节点，也能点击定位右侧独有的节点", async () => {
    const view = fakeDiffView();
    view.right.nodes[1].detail.name = "relu_extra";
    openDialog.mockResolvedValueOnce("/tmp/left.onnx").mockResolvedValueOnce("/tmp/right.onnx");
    diffModels.mockResolvedValue(view);
    render(<App />);
    fireEvent.click(toolbarButton("对比模型"));
    await waitFor(() => expect(document.querySelectorAll(".netron-graph")).toHaveLength(2));
    fireEvent.click(toolbarButton("搜索节点"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "relu" } });
    expect(screen.getByText("1/2")).toBeVisible();
    fireEvent.click(screen.getByTitle("relu_extra"));
    await waitFor(() => expect(document.querySelector("g.node.diff-focused")).toHaveAttribute("data-node-id", "n1"));
    fireEvent.click(screen.getByRole("button", { name: "关闭搜索" }));
    expect(screen.getByText("relu_extra")).toBeVisible();
  });

  it("打开模型后显示图与节点详情", async () => {
    const view = fakeGraphView("a.onnx");
    const path = "/Users/me/GitHub/loom/example/a.onnx";
    view.meta.path = path;
    openDialog.mockResolvedValue(path);
    openModel.mockResolvedValue(view);

    render(<App />);
    fireEvent.click(toolbarButton("打开模型"));

    await waitFor(() => {
      expect(openModel).toHaveBeenCalledWith(path);
    });
    await screen.findByRole("heading", { name: "a.onnx" });
    expect(screen.getByRole("toolbar").previousElementSibling).toBeNull();
    // 状态栏还应带出 IR 与 opset 信息（这两处是唯一的）。
    expect(screen.getByText(/IR 8/)).toBeInTheDocument();
    // `chips` 必须端到端透传到渲染层：图里的节点 DOM 要出现 chip 名字与形状值。
    await waitFor(() => {
      const graph = document.querySelector(".netron-graph");
      expect(graph?.textContent).toContain("W");
      expect(graph?.textContent).toContain("〈3×3×1×1〉");
    });
  });

  it("点击计算图里的节点后，右侧显示该节点的详情", async () => {
    const view = fakeGraphView("a.onnx");
    const path = "/Users/me/GitHub/loom/example/a.onnx";
    view.meta.path = path;
    openDialog.mockResolvedValue(path);
    openModel.mockResolvedValue(view);

    render(<App />);
    fireEvent.click(toolbarButton("打开模型"));

    // 必须点到渲染器真正画出的节点，而不能只测试列表或状态回调。
    await waitFor(() => {
      expect(document.querySelectorAll(".netron-graph g.node").length).toBeGreaterThan(0);
      expect(document.querySelector<HTMLElement>(".netron-graph .netron-canvas")?.style.width).toMatch(/px$/);
    });
    const graph = document.querySelector<HTMLElement>(".netron-graph")!;

    const title = within(graph).getByText("Relu");
    // 渲染器的挂载是异步的。先模拟浏览器的 pointerdown/pointerup，再派发
    // click；只用 HTMLElement.click() 会绕过真实指针手势，测不出事件层回归。
    await act(async () => {
      fireEvent.pointerDown(title, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
      fireEvent.pointerUp(title, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
      fireEvent.click(title);
    });

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: "ai.onnx::Relu" })).toBeInTheDocument();
      expect(screen.getByText("relu_0")).toBeInTheDocument();
      expect(screen.queryByText("model_version")).not.toBeInTheDocument();
    });
  });

  it("默认关闭缩略图，设置即时切换并跨重启记住选择", async () => {
    const view = fakeGraphView("minimap.onnx");
    openDialog.mockResolvedValue(view.meta.path);
    openModel.mockResolvedValue(view);
    const firstRender = render(<App />);

    fireEvent.click(toolbarButton("打开模型"));
    await waitFor(() => expect(document.querySelector(".netron-graph svg")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /图缩略图导航/ })).not.toBeInTheDocument();
    fireEvent.click(toolbarButton("设置"));
    const toggle = screen.getByRole("switch", { name: "显示缩略图" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(window.localStorage.getItem("loom-show-minimap")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(window.localStorage.getItem("loom-show-minimap")).toBe("true");
    expect(await screen.findByRole("button", { name: /图缩略图导航/ })).toBeInTheDocument();

    firstRender.unmount();
    render(<App />);
    fireEvent.click(toolbarButton("设置"));
    expect(screen.getByRole("switch", { name: "显示缩略图" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(toolbarButton("打开模型"));
    await waitFor(() => expect(document.querySelector(".netron-graph svg")).toBeInTheDocument());
    expect(await screen.findByRole("button", { name: /图缩略图导航/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: "显示缩略图" }));
    expect(screen.queryByRole("button", { name: /图缩略图导航/ })).not.toBeInTheDocument();
    expect(window.localStorage.getItem("loom-show-minimap")).toBe("false");
  });

  it("默认隐藏 Attribute，设置即时切换并记住选择，不修改节点详情", async () => {
    const view = fakeGraphView("attributes.onnx");
    view.nodes[0].args = [["alpha", "0.1"]];
    view.nodes[0].detail.attributes = [
      { name: "alpha", value: "0.1", kind: "float" },
    ];
    openDialog.mockResolvedValue(view.meta.path);
    openModel.mockResolvedValue(view);
    const firstRender = render(<App />);

    fireEvent.click(toolbarButton("设置"));
    const toggle = screen.getByRole("switch", { name: "显示 Attribute" });
    expect(within(toolbarButton("设置")).queryByText("设置")).not.toBeInTheDocument();
    expect(toolbarButton("设置")).toHaveAttribute("title", "设置");
    expect(toolbarButton("设置").querySelector("svg")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(window.localStorage.getItem("loom-show-attributes")).toBeNull();

    fireEvent.click(toolbarButton("打开模型"));
    await waitFor(() => expect(document.querySelectorAll(".netron-graph .node-argument")).toHaveLength(1));
    expect(document.querySelector(".netron-graph")!.textContent).toContain("W");
    expect(document.querySelector(".netron-graph")!.textContent).toContain("〈3×3×1×1〉");
    expect(document.querySelector(".netron-graph")!.textContent).not.toContain("alpha");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(window.localStorage.getItem("loom-show-attributes")).toBe("true");
    const rows = () => document.querySelectorAll(".netron-graph .node-argument");
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect([...rows()].some(row => row.textContent?.includes("alpha = 0.1"))).toBe(true);

    // 选择节点会让设置面板收起，但节点详情仍可查看完整属性。
    const title = document.querySelector<SVGTextElement>('.netron-graph g.node[data-node-id="n0"] text')!;
    await act(async () => {
      fireEvent.pointerDown(title, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
      fireEvent.pointerUp(title, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
      fireEvent.click(title);
    });
    expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "ai.onnx::Relu" })).toBeInTheDocument());
    fireEvent.click(screen.getByText("属性"));
    expect(screen.getByText("属性").closest("details")).toHaveTextContent("alpha");
    expect(screen.getByText("属性").closest("details")).toHaveTextContent("0.1");

    fireEvent.click(toolbarButton("设置"));
    const close = within(screen.getByRole("dialog", { name: "设置" })).getByRole("button", { name: "关闭设置" });
    close.focus();
    fireEvent.click(close);
    expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument();
    expect(toolbarButton("设置")).toHaveFocus();
    fireEvent.click(toolbarButton("设置"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument();
    expect(toolbarButton("设置")).toHaveFocus();

    fireEvent.click(toolbarButton("设置"));
    fireEvent.pointerDown(within(screen.getByRole("dialog", { name: "设置" })).getByRole("heading", { name: "设置" }));
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument();

    firstRender.unmount();
    const restoredRender = render(<App />);
    fireEvent.click(toolbarButton("设置"));
    expect(screen.getByRole("switch", { name: "显示 Attribute" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toolbarButton("打开模型"));
    await waitFor(() => expect(document.querySelectorAll(".netron-graph .node-argument")).toHaveLength(2));
    const previousSvg = document.querySelector(".netron-graph svg");
    fireEvent.click(screen.getByRole("switch", { name: "显示 Attribute" }));
    expect(window.localStorage.getItem("loom-show-attributes")).toBe("false");
    await waitFor(() => {
      expect(document.querySelector(".netron-graph svg")?.isConnected).toBe(true);
      expect(document.querySelectorAll(".netron-graph .node-argument")).toHaveLength(1);
    });
    expect(document.querySelector(".netron-graph svg")).not.toBe(previousSvg);
    expect(document.querySelector(".netron-graph")!.textContent).not.toContain("alpha");
    expect(document.querySelector(".netron-graph")!.textContent).toContain("W");
    restoredRender.unmount();
  });

  it("对比图开启后显示两侧属性，关闭时同步重排为该显示的标签数", async () => {
    window.localStorage.setItem("loom-show-attributes", "true");
    const view = fakeDiffView();
    view.left.nodes[0].args = [["alpha", "0.1"]];
    view.right.nodes[0].args = [["alpha", "0.2"], ["beta", "3"]];
    openDialog.mockResolvedValueOnce("/tmp/left.onnx").mockResolvedValueOnce("/tmp/right.onnx");
    diffModels.mockResolvedValue(view);
    render(<App />);
    fireEvent.click(toolbarButton("对比模型"));
    const graphs = () => Array.from(document.querySelectorAll<HTMLElement>(".netron-graph"));
    const counts = () => graphs().map(graph => graph.querySelectorAll(".node-argument").length);
    await waitFor(() => {
      expect(graphs()).toHaveLength(2);
      expect(graphs().every(graph => graph.querySelector("svg")?.isConnected)).toBe(true);
      expect(counts()).toEqual([2, 4]);
    });
    expect(measureCalls).toEqual(graphs());
    expect(graphs()[0].textContent).toContain("alpha = 0.1");
    expect(graphs()[1].textContent).toContain("alpha = 0.2");
    const initialLayouts = layoutUnionCalls.length;
    const previousSvgs = graphs().map(graph => graph.querySelector("svg"));

    fireEvent.click(toolbarButton("设置"));
    const toggle = screen.getByRole("switch", { name: "显示 Attribute" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(layoutUnionCalls.length).toBeGreaterThan(initialLayouts);
      expect(counts()).toEqual([1, 2]);
      expect(graphs().every((graph) => {
        const svg = graph.querySelector("svg");
        return svg?.isConnected && svg.textContent?.includes("W");
      })).toBe(true);
    });
    expect(window.localStorage.getItem("loom-show-attributes")).toBe("false");
    expect(layoutUnionCalls.length).toBeGreaterThan(initialLayouts);
    expect(measureCalls).toEqual([...graphs(), ...graphs()]);
    expect(graphs().map(graph => graph.querySelector("svg"))).not.toEqual(previousSvgs);
    for (const graph of graphs()) expect(graph.textContent).not.toContain("alpha");
  });

  it("欢迎页取消打开模型后仍可打开或对比", async () => {
    openDialog.mockResolvedValueOnce(null);

    render(<App />);
    await act(async () => {
      fireEvent.click(toolbarButton("打开模型"));
    });
    expect(screen.getAllByRole("button", { name: "打开模型" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "对比模型" })).toHaveLength(2);
    expect(openModel).not.toHaveBeenCalled();
  });

  it("进入 diff 模式并展示两侧图与汇总", async () => {
    openDialog.mockResolvedValueOnce("/tmp/left.onnx").mockResolvedValueOnce("/tmp/right.onnx");
    diffModels.mockResolvedValue(fakeDiffView());

    render(<App />);
    fireEvent.click(toolbarButton("对比模型"));

    await waitFor(() => {
      expect(diffModels).toHaveBeenCalledWith("/tmp/left.onnx", "/tmp/right.onnx");
    });
    // 两侧画布各保留自己的文件名。
    expect(await screen.findByText("left.onnx")).toBeInTheDocument();
    expect(screen.getByText("right.onnx")).toBeInTheDocument();
    // 汇总面板必须把比较结果说出来，而不是只画两张图。
    // 用标签查而不是查数字：数字与标签分处两个元素，`getByText("变化")` 更稳。
    expect(screen.getByText("变化")).toBeInTheDocument();

    // 核心契约：两侧共享同一套 dagre 布局。断言 `layoutUnion` 被调用过、
    // 且左/右两侧的节点都进了并集 —— 只要有一侧没进来，就用的是各自的布局。
    await waitFor(() => {
      expect(layoutUnionCalls.length).toBeGreaterThan(0);
    });
    const [leftArgs, rightArgs] = layoutUnionCalls[0] as [
      Array<{ id: string }>,
      Array<{ id: string }>,
    ];
    const leftIds = leftArgs.map((n) => n.id);
    const rightIds = rightArgs.map((n) => n.id);
    // 两侧确实不同，否则这条断言证明不了并集被算过。
    expect(rightIds).toContain("n1");
    expect(leftIds).not.toContain("n1");
    // 共有节点必须同时来自两侧 —— 两侧都被喂进同一次布局。
    expect(leftIds).toContain("n0");
    expect(rightIds).toContain("n0");
    // 节点尺寸必须测到，否则并集布局全是 0 尺寸、两栏坐标会塌到原点。
    const sizes = layoutUnionCalls[0][4] as Record<string, { width: number }>;
    expect(Object.keys(sizes).length).toBeGreaterThan(0);
    expect(Object.keys(sizes)).toContain("n1");
  });

  it("对比模式双向滚动，工具栏缩放和重置同时作用于两张图", async () => {
    openDialog.mockResolvedValueOnce("/tmp/left.onnx").mockResolvedValueOnce("/tmp/right.onnx");
    diffModels.mockResolvedValue(fakeDiffView());
    render(<StrictMode><App /></StrictMode>);
    fireEvent.click(toolbarButton("对比模型"));

    const widths = () => Array.from(
      document.querySelectorAll<HTMLElement>(".netron-graph .netron-canvas"),
      canvas => canvas.style.width,
    );
    await waitFor(() => {
      expect(widths()).toHaveLength(2);
      expect(widths()[0]).toMatch(/px$/);
      expect(widths()[1]).toBe(widths()[0]);
    });
    const initial = widths();
    const zoom = toolbarButton("重置缩放");
    const initialZoom = zoom.textContent;
    const [left, right] = document.querySelectorAll<HTMLElement>(".netron-graph");
    left.scrollTop = 510;
    fireEvent.scroll(left);
    expect(right.scrollTop).toBe(510);
    right.scrollTop = 140;
    fireEvent.scroll(right);
    expect(left.scrollTop).toBe(140);
    fireEvent.click(toolbarButton("放大"));
    expect(widths()[0]).not.toBe(initial[0]);
    expect(zoom.textContent).not.toBe(initialZoom);
    expect(widths()[1]).toBe(widths()[0]);
    expect(right.scrollTop).toBe(left.scrollTop);
    fireEvent.click(toolbarButton("重置缩放"));
    expect(widths()).toEqual(initial);
    expect(zoom.textContent).toBe(initialZoom);
    expect(right.scrollTop).toBe(left.scrollTop);
  });

  it("右侧独有的新增节点可从列表定位，定位后双栏仍同步", async () => {
    const view = fakeDiffView();
    view.left.nodes[0].status = "changed";
    view.right.nodes[0].status = "changed";
    view.summary.added = 1;
    openDialog.mockResolvedValueOnce("/tmp/left.onnx").mockResolvedValueOnce("/tmp/right.onnx");
    diffModels.mockResolvedValue(view);
    render(<App />);
    fireEvent.click(toolbarButton("对比模型"));
    const graphs = () => document.querySelectorAll<HTMLElement>(".netron-graph");
    await waitFor(() => {
      expect(document.querySelectorAll(".netron-graph .diff-badge")).toHaveLength(3);
      expect(graphs()[1].querySelector<HTMLElement>(".netron-canvas")?.style.height).toMatch(/px$/);
    });
    const [left, right] = graphs();
    left.scrollTop = 8000;
    fireEvent.scroll(left);
    const row = screen.getByRole("button", { name: "Add" });
    fireEvent.click(screen.getByText("新增节点"));
    fireEvent.click(row);
    expect(await screen.findByRole("heading", { level: 2, name: "ai.onnx::Relu" })).toBeInTheDocument();
    expect(screen.getByText("输入")).toBeInTheDocument();
    expect(right.querySelector(".diff-added.diff-focused")).toBeTruthy();
    expect(left.scrollTop).toBeLessThan(8000);
    expect(left.scrollTop).toBe(right.scrollTop);
    fireEvent.click(document.querySelector(".netron-graph")!);
    expect(screen.getByText("节点变化")).toBeInTheDocument();
    expect(screen.queryByText("输入")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("节点变化"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Relu/ })); });
    expect(document.querySelectorAll(".diff-changed.diff-focused")).toHaveLength(2);
    expect(right.querySelector(".diff-added.diff-focused")).toBeNull();
  });

  it("对比页点击节点显示节点详情，点击画布空白回到差异概览", async () => {
    const view = fakeDiffView();
    openDialog.mockResolvedValueOnce("/tmp/left.onnx").mockResolvedValueOnce("/tmp/right.onnx");
    diffModels.mockResolvedValue(view);
    render(<App />);
    fireEvent.click(toolbarButton("对比模型"));

    await waitFor(() => {
      expect(document.querySelectorAll(".netron-graph g.node[data-node-id]").length).toBeGreaterThan(0);
      expect(screen.getByText("节点变化")).toBeInTheDocument();
    });

    const graph = document.querySelector<HTMLElement>(".netron-graph")!;
    const node = graph.querySelector<HTMLElement>('g.node[data-node-id="n0"]')!;
    await act(async () => {
      fireEvent.pointerDown(node, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
      fireEvent.pointerUp(node, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
      fireEvent.click(node.querySelector("text")!);
    });

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: "ai.onnx::Relu" })).toBeInTheDocument();
      expect(screen.getByText("输入")).toBeInTheDocument();
      expect(screen.getByText("节点变化")).not.toBeVisible();
    });

    await act(async () => {
      fireEvent.click(graph);
    });
    expect(screen.getByText("节点变化")).toBeInTheDocument();
    expect(screen.queryByText("输入")).not.toBeInTheDocument();
    expect(graph.querySelectorAll("g.node.diff-focused")).toHaveLength(0);
  });

  it("按需读取左右节点详情并忽略晚到的旧选择", async () => {
    const view = fakeDiffView();
    const left = view.left.nodes[0];
    const right = view.right.nodes[0];
    left.detail.op_id = "left::Relu";
    right.detail.op_id = "right::Relu";
    let finishLeft!: (value: NodeDetail) => void;
    readNode.mockReturnValueOnce(new Promise((resolve) => { finishLeft = resolve; }));
    openDialog.mockResolvedValueOnce(view.left.meta.path).mockResolvedValueOnce(view.right.meta.path);
    diffModels.mockResolvedValue(view);
    render(<App />);
    fireEvent.click(toolbarButton("对比模型"));
    await waitFor(() => expect(document.querySelectorAll("[data-graph-ready]")).toHaveLength(2));
    expect(readNode).not.toHaveBeenCalled();
    const [a, b] = document.querySelectorAll(".netron-graph");
    fireEvent.click(a.querySelector('[data-node-id="n0"]')!);
    expect(readNode).toHaveBeenCalledWith({ session: 1, side: "left" }, "n0");
    fireEvent.click(b.querySelector('[data-node-id="n0"]')!);
    expect(await screen.findByRole("heading", { name: "right::Relu" })).toBeInTheDocument();
    await act(async () => finishLeft(left.detail));
    expect(screen.queryByRole("heading", { name: "left::Relu" })).toBeNull();
    fireEvent.click(b);
    await act(async () => fireEvent.click(b.querySelector('[data-node-id="n0"]')!));
    expect(screen.getByRole("heading", { name: "right::Relu" })).toBeInTheDocument();
    expect(readNode).toHaveBeenCalledTimes(2);
  });

  it.each(["A", "B"])("取消选择 %s 侧文件时保留当前对比和选中节点", async (side) => {
    const view = fakeDiffView();
    const [left, right] = [view.left.meta.path, view.right.meta.path];
    diffModels.mockResolvedValueOnce(view);
    openDialog.mockResolvedValueOnce(left).mockResolvedValueOnce(right);
    render(<App />);
    fireEvent.click(toolbarButton("对比模型"));
    await waitFor(() => expect(document.querySelectorAll("[data-graph-ready]")).toHaveLength(2));
    const graphs = Array.from(document.querySelectorAll(".netron-graph svg"));
    const node = graphs[1].querySelector('[data-node-id="n0"]')!;
    await act(async () => fireEvent.click(node));
    const details = screen.getByRole("heading", { name: "ai.onnx::Relu" });

    if (side === "B") openDialog.mockResolvedValueOnce("/tmp/other-left.onnx");
    openDialog.mockResolvedValueOnce(null);
    await act(async () => fireEvent.click(toolbarButton("对比模型")));

    expect(openDialog).toHaveBeenCalledTimes(side === "A" ? 3 : 4);
    expect(diffModels).toHaveBeenCalledTimes(1);
    expect(Array.from(document.querySelectorAll(".netron-graph svg"))).toEqual(graphs);
    expect(node).toHaveClass("diff-focused");
    expect(screen.getByRole("heading", { name: "ai.onnx::Relu" })).toBe(details);
  });

  it("较早的加载请求晚返回时保留最新模型", async () => {
    let finish!: (view: GraphView) => void;
    openModel.mockReturnValueOnce(new Promise<GraphView>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(fakeGraphView("new.onnx"));
    render(<App />);
    const { __loomSelfCheckLoad: load } = window as Window & {
      __loomSelfCheckLoad?: (path: string) => Promise<void>;
    };
    if (!load) throw new Error("缺少自检加载函数");
    let previous!: Promise<void>;
    await act(async () => {
      previous = load("old.onnx");
      await load("new.onnx");
    });
    await act(async () => {
      finish(fakeGraphView("old.onnx"));
      await previous;
    });
    expect(screen.getAllByTitle("/tmp/new.onnx").length).toBeGreaterThan(0);
    expect(screen.queryAllByTitle("/tmp/old.onnx")).toHaveLength(0);
  });

  it("文件选择器报错时保留工作区，并允许重新选择", async () => {
    const current = fakeGraphView("current.onnx");
    const next = fakeGraphView("retry.onnx");
    openDialog
      .mockResolvedValueOnce(current.meta.path)
      .mockRejectedValueOnce(new Error("dialog failed"))
      .mockResolvedValueOnce(next.meta.path);
    openModel.mockResolvedValueOnce(current).mockResolvedValueOnce(next);
    render(<App />);
    fireEvent.click(toolbarButton("打开模型"));
    const heading = await screen.findByRole("heading", { name: "current.onnx" });
    fireEvent.click(toolbarButton("打开模型"));
    expect(await screen.findByText("dialog failed")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "current.onnx" })).toBe(heading);
    fireEvent.click(screen.getByRole("button", { name: "重新选择" }));
    expect(await screen.findByRole("heading", { name: "retry.onnx" })).toBeVisible();
    expect(screen.queryByText("dialog failed")).not.toBeInTheDocument();
  });

  it("首次加载失败后可用原路径直接重试", async () => {
    const view = fakeGraphView("bad.onnx");
    openDialog.mockResolvedValueOnce(view.meta.path);
    const { LoomApiError } = await import("@/lib/api");
    openModel
      .mockRejectedValueOnce(new LoomApiError("parse", "不是合法的 ONNX"))
      .mockResolvedValueOnce(view);

    render(<App />);
    fireEvent.click(toolbarButton("打开模型"));

    expect(await screen.findByRole("heading", { name: "打开失败" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("不是合法的 ONNX");
    expect(screen.getByText(view.meta.path!)).toBeVisible();
    expect(screen.queryByRole("button", { name: "重新打开上次工作区" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    expect(await screen.findByRole("heading", { name: "bad.onnx" })).toBeVisible();
    expect(openDialog).toHaveBeenCalledTimes(1);
    expect(openModel.mock.calls).toEqual([[view.meta.path], [view.meta.path]]);
  });

  it("对比失败保留 A/B 顺序，可以重试或从磁盘重新打开上一组", async () => {
    const view = fakeDiffView();
    const original = [view.left.meta.path, view.right.meta.path];
    const failed = ["/tmp/new-left.onnx", "C:\\models\\new-right.onnx"];
    openDialog
      .mockResolvedValueOnce(original[0])
      .mockResolvedValueOnce(original[1])
      .mockResolvedValueOnce(failed[0])
      .mockResolvedValueOnce(failed[1])
      .mockResolvedValueOnce("/tmp/other-left.onnx")
      .mockResolvedValueOnce(null);
    diffModels
      .mockResolvedValueOnce(view)
      .mockRejectedValueOnce(new Error("compare failed"))
      .mockRejectedValueOnce(new Error("retry failed"))
      .mockResolvedValueOnce(view);
    render(<App />);
    fireEvent.click(toolbarButton("对比模型"));
    const graphTitle = await screen.findByText("right.onnx");

    fireEvent.click(toolbarButton("对比模型"));
    expect(await screen.findByText("compare failed")).toBeVisible();
    expect(screen.getByText(`A · ${failed[0]}`)).toBeVisible();
    expect(screen.getByText(`B · ${failed[1]}`)).toBeVisible();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "选择其他文件" })));
    expect(screen.getByText("compare failed")).toBeVisible();
    expect(diffModels).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    expect(await screen.findByText("retry failed")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "重新打开上次工作区" }));
    expect(await screen.findByText("right.onnx")).not.toBe(graphTitle);
    expect(diffModels.mock.calls).toEqual([original, failed, failed, original]);
    expect(openDialog).toHaveBeenCalledTimes(6);
  });
});
