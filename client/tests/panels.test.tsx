import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { tensorPreview } from "@/lib/api";
import { DiffSummaryPanel } from "@/components/panels/DiffSummaryPanel";
import { Inspector } from "@/components/panels/Inspector";
import type {
  DiffSummary,
  NodeChangeView,
  NodeDetail,
  RenderNode,
} from "@/types/loom";

vi.mock("@/lib/api", () => ({ tensorPreview: vi.fn() }));

function operatorNode(overrides: Partial<NodeDetail> = {}): RenderNode<NodeDetail> {
  return {
    id: "n0",
    label: "Gemm",
    category: "layer",
    args: [["alpha", "1"]],
    chips: [],
    status: "same",
    kind: "operator",
    detail: {
      kind: "operator",
      op_id: "ai.onnx::Gemm",
      op_type: "Gemm",
      domain: "ai.onnx",
      name: "gemm_0",
      overload: "",
      doc_string: "",
      inputs: [
        {
          id: "v0",
          name: "X",
          ty: "float32[1, 3]",
          initializer: null,
          is_graph_input: true,
          is_graph_output: false,
        },
        null,
      ],
      outputs: [],
      attributes: [{ name: "alpha", value: "1.0", kind: "float" }],
      subgraph_count: 0,
      metadata: [],
      input_shapes: [],
      output_shapes: [],
      ...overrides,
    },
  };
}

describe("Inspector", () => {
  it("直接展示 Reshape 的版本、参数名和值", () => {
    const data = operatorNode().detail.inputs[0]!;
    const node = operatorNode({
      op_id: "Reshape", op_type: "Reshape", schema_version: 5,
      input_names: ["data", "shape"], output_names: ["reshaped"],
      inputs: [data, { ...data, name: "shape_tensor", ty: "?", initializer: {
        category: "Initializer", data_type: "int64", dims: [5], elements: 5,
        source: "raw_data", byte_len: 40, external_file: null,
        preview: ["1", "10", "24", "56", "56"],
      }}],
      outputs: [{ ...data, name: "output" }],
    });
    render(<Inspector node={node} />);
    for (const text of ["ai.onnx v5", "data", "shape", "reshaped", "Initializer", "int64[5]", "[1, 10, 24, 56, 56]"]) {
      expect(screen.getByText(text)).toBeVisible();
    }
  });

  it("折叠张量后仍能读到参数、类型与完整路径", () => {
    const node = operatorNode({ input_names: ["shape"] });
    const input = node.detail.inputs[0]!;
    input.name = "/visual/block2/deep/Constant_1_output_0";
    input.ty = "int64[2]";
    input.initializer = {
      category: "Initializer", data_type: "int64", dims: [2],
      elements: 2, source: "raw_data", byte_len: 16, external_file: null,
      preview: ["10", "24"],
    };
    render(<Inspector node={node} />);
    const slot = screen.getByText("shape");
    expect(screen.getByText("[10, 24]")).toBeVisible();
    fireEvent.click(slot);
    expect(screen.getByText("[10, 24]")).not.toBeVisible();
    expect(screen.getByText("int64[2]")).toBeVisible();
    expect(slot.closest("summary")?.textContent).toContain(input.name);
  });

  it("按需展开多维权重并保留整数精度", async () => {
    const node = operatorNode({input_names: ["W"]});
    const w = node.detail.inputs[0]!;
    w.initializer = {
      category: "Initializer", data_type: "int64", dims: [2, 2],
      elements: 4, source: "typed_data", byte_len: 32, external_file: null,
      preview: ["1", "2"],
    };
    vi.mocked(tensorPreview).mockResolvedValueOnce(["1", "2", "3", "9007199254740993"]);
    render(<Inspector node={node} model={{ session: 1, side: "left" }} />);
    expect(tensorPreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name: "查看更多"}));
    expect(tensorPreview).toHaveBeenCalledWith({ session: 1, side: "left" }, "X", null);
    expect(await screen.findByText("[[1, 2], [3, 9007199254740993]]")).toBeVisible();
    expect(screen.queryByText("查看更多")).toBeNull();
  });

  it("没有选中节点时提示点击", () => {
    render(<Inspector node={null} />);
    expect(screen.getByText(/点击图上的任意节点/)).toBeInTheDocument();
  });

  it("渲染输入槽位，空槽位单独标注", () => {
    render(<Inspector node={operatorNode()} />);
    expect(screen.getByText("X")).not.toBeVisible();
    fireEvent.click(screen.getByText("输入"));
    expect(screen.getByText("X")).toBeVisible();
    const shape = screen.getByText("float32[1, 3]");
    expect(shape).not.toBeVisible();
    fireEvent.click(screen.getByText("X"));
    expect(shape).toBeVisible();
    fireEvent.click(screen.getByText("X"));
    expect(shape).not.toBeVisible();
    // 第二个输入是 null，ONNX 里表示可选输入缺省。
    expect(screen.getByText(/可选输入未连接/)).toBeVisible();
    expect(screen.getByText(/可选输入未连接/).closest("summary")).toBeNull();
  });

  it("渲染属性与算子标识", () => {
    render(<Inspector node={operatorNode()} />);
    expect(screen.getByRole("heading", { name: "ai.onnx::Gemm" })).toHaveTextContent("Gemm");
    expect(screen.getByText("ai.onnx")).toBeVisible();
    fireEvent.click(screen.getByText("属性"));
    expect(screen.getByText("1.0")).toBeVisible();
    expect(screen.getByText("float32")).not.toBeVisible();
    fireEvent.click(screen.getByText("alpha"));
    expect(screen.getByText("float32")).toBeVisible();
  });

  it("输入输出可逐行展开，无类型信息的行不显示开关", () => {
    const node = operatorNode();
    const x = node.detail.inputs[0]!;
    node.detail.outputs = [
      { ...x, name: "Y", ty: "float32[1, 4]" },
      { ...x, name: "Z", ty: "?" },
    ];
    render(<Inspector node={node} />);
    fireEvent.click(screen.getByText("输入"));
    fireEvent.click(screen.getByText("输出"));
    fireEvent.click(screen.getByText("Y"));
    expect(screen.getByText("float32[1, 4]")).toBeVisible();
    expect(screen.getByText("float32[1, 3]")).not.toBeVisible();
    expect(screen.getByText("Z").closest("summary")).toBeNull();
    fireEvent.click(screen.getByText("X"));
    expect(screen.getByText("float32[1, 4]")).toBeVisible();
    expect(screen.getByText("float32[1, 3]")).toBeVisible();
  });

  it("标题去重，输入按槽位计数，切换节点后恢复折叠", () => {
    const node = operatorNode({ op_id: "Gemm" });
    const { rerender } = render(<Inspector node={node} />);
    expect(screen.getAllByText("Gemm")).toHaveLength(1);
    expect(screen.getByText("gemm_0")).toBeInTheDocument();
    const summary = screen.getByText("输入");
    expect(summary).toHaveTextContent("输入2");
    expect(screen.queryByText("输出")).not.toBeInTheDocument();
    expect(summary.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(summary);
    fireEvent.click(screen.getByText("X"));
    expect(summary.closest("details")).toHaveAttribute("open");
    expect(screen.getByText("属性").closest("details")).not.toHaveAttribute(
      "open",
    );
    rerender(<Inspector node={{ ...node, id: "n1" }} />);
    expect(screen.getByText("输入").closest("details")).not.toHaveAttribute(
      "open",
    );
    fireEvent.click(screen.getByText("输入"));
    expect(screen.getByText("float32[1, 3]")).not.toBeVisible();
  });

  it("权重类型与声明一致时只显示一次，不一致时保留两者", () => {
    const node = operatorNode();
    node.detail.inputs = [
      {
        id: "w0",
        name: "weight",
        ty: "float32[4, 3]",
        initializer: {
          data_type: "float32",
          dims: [4, 3],
          elements: 12,
          source: "raw_data",
          byte_len: 48,
          external_file: null,
        },
        is_graph_input: false,
        is_graph_output: false,
      },
    ];
    const { rerender } = render(<Inspector node={node} />);
    fireEvent.click(screen.getByText("输入"));
    expect(screen.getByText("raw_data")).not.toBeVisible();
    fireEvent.click(screen.getByText("weight"));
    expect(screen.getByText("raw_data")).toBeVisible();
    expect(screen.getAllByText(/float32\s*\[4, 3\]/)).toHaveLength(1);
    expect(screen.getByText(/raw_data/)).toBeInTheDocument();
    node.detail.inputs[0]!.ty = "float32[?, 3]";
    rerender(<Inspector node={node} />);
    expect(screen.getByText("float32[?, 3]")).toBeInTheDocument();
    expect(screen.getByText("float32[4, 3]")).toBeInTheDocument();
    expect(screen.getByText("存储")).toBeInTheDocument();
  });

  it("external data 明确提示暂不支持读取", () => {
    // 只给 source="external" 会让界面看起来「数据就在这」，必须显式提示。
    const node = operatorNode();
    node.detail.inputs = [
      {
        id: "w0",
        name: "weight",
        ty: "float32[4, 3]",
        initializer: {
          data_type: "float32",
          dims: [4, 3],
          elements: 12,
          source: "external",
          byte_len: null,
          external_file: "weights.bin",
        },
        is_graph_input: false,
        is_graph_output: false,
      },
    ];
    render(<Inspector node={node} />);
    expect(screen.getByText(/weights\.bin/)).toBeInTheDocument();
    expect(screen.getByText(/暂不支持读取/)).toBeInTheDocument();
  });

  it("有子图时提示暂不支持展开", () => {
    render(<Inspector node={operatorNode({ subgraph_count: 2 })} />);
    expect(screen.getByText(/暂不支持展开查看/)).toBeInTheDocument();
  });

  it("没有选中节点但给了模型信息时展示版本与 metadata_props", () => {
    // 这三项是需求方点名要看的：model_version、metadata_props、以及解析
    // 这份文件用的 ONNX schema 版本。之前它们只在 DTO 里、界面上找不到。
    render(
      <Inspector
        node={null}
        onnxVersion="1.23.2"
        meta={{
          path: "/tmp/model.onnx",
          file_name: "model.onnx",
          size: 2048,
          ir_version: 8,
          model_version: 3,
          producer: "pytorch",
          producer_version: "2.5.0",
          domain: "",
          doc_string: "",
          metadata: [{ key: "model_version_tag", value: "v1.2.3" }],
          opsets: [{ domain: "", display_domain: "ai.onnx", version: 17 }],
          function_count: 0,
          graph_name: "main",
        }}
      />,
    );
    expect(screen.getByText("model.onnx")).toBeInTheDocument();
    // model_version 的值必须真的渲染出来。
    expect(screen.getByText("model_version")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    // ONNX schema 版本。
    expect(screen.getByText("1.23.2")).toBeInTheDocument();
    // metadata_props 是标准字段，要原样列出 key/value。
    expect(screen.getByText("model_version_tag")).toBeInTheDocument();
    expect(screen.getByText("v1.2.3")).toBeInTheDocument();
    // 没选中节点时不该再说"点击节点查看详情"。
    expect(screen.queryByText(/点击图上的任意节点/)).not.toBeInTheDocument();
  });
});

function summary(overrides: Partial<DiffSummary> = {}): DiffSummary {
  return {
    same: 10,
    changed: 2,
    removed: 1,
    added: 3,
    removed_values: 0,
    added_values: 0,
    empty: false,
    graph_issues: 0,
    inputs: [],
    outputs: [],
    meta_notes: [],
    uncompared: [],
    ...overrides,
  };
}

function change(overrides: Partial<NodeChangeView> = {}): NodeChangeView {
  return {
    id: "n1",
    method: "local",
    left: "n1",
    right: "n1",
    op_type_changed: false,
    left_op: "Relu",
    right_op: "Relu",
    input_count_changed: false,
    output_count_changed: false,
    attributes: [],
    inputs: [],
    ...overrides,
  };
}

describe("DiffSummaryPanel", () => {
  it("shows function changes and incomplete coverage together", () => {
    render(
      <DiffSummaryPanel
        summary={summary({ changed: 0, added: 0, removed: 0, uncompared: [{ kind: "training_graphs", left: 1, right: 0 }] })}
        changes={[]}
        functions={[{ domain: "local.test", name: "Activation", overload: "v2", status: "changed" }]}
      />,
    );
    expect(screen.getByText("对比未覆盖全部内容")).toBeVisible();
    expect(screen.getByText("训练图 · A：1 项 · B：0 项")).toBeVisible();
    expect(screen.queryByText("在已比较的范围内未发现差异")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("本地函数变化"));
    expect(screen.getByText("local.test::Activation (v2)")).toBeVisible();
  });

  it("shows a confirmed sparse value change alongside unverified indices", () => {
    render(
      <DiffSummaryPanel
        summary={summary({ changed: 0, added: 0, removed: 0 })}
        changes={[]}
        expandedWeightId="weight:w"
        weights={[{
          id: "weight:w",
          name: "w",
          status: "changed",
          verification: "partial",
          sparse_changes: ["values"],
          unverified_sparse_parts: ["indices"],
          left: { dataType: "float32", dims: [2], sparse: true, preview: ["1"], hasMore: false },
          right: { dataType: "float32", dims: [2], sparse: true, preview: ["2"], hasMore: false },
          consumers: [],
        }]}
      />,
    );
    expect(screen.getByText("对比未覆盖全部内容")).toBeVisible();
    fireEvent.click(screen.getByText("权重变化"));
    expect(screen.getByText("稀疏存储值变化")).toBeVisible();
    expect(screen.getByText("稀疏索引未验证")).toBeVisible();
  });

  it("结构一致时给出明确结论", () => {
    render(
      <DiffSummaryPanel
        summary={summary({ empty: true, changed: 0, added: 0, removed: 0 })}
        changes={[]}
      />,
    );
    expect(screen.getByText("在已比较的范围内未发现差异")).toBeInTheDocument();
  });

  it("在节点和图输出的差异中展示原始槽位及来源", () => {
    const left = { kind: "produced", name: "a", node: "Split", output_slot: 0 } as const;
    const right = { kind: "produced", name: "b", node: "Split", output_slot: 1 } as const;
    render(
      <DiffSummaryPanel
        summary={summary({ outputs: [{name: "y", left: "float32[1]", right: "float32[1]", source: {left, right}}] })}
        changes={[change({ inputs: [{ slot: 2, left, right }] })]}
      />,
    );
    fireEvent.click(screen.getByText("节点变化"));
    fireEvent.click(screen.getByText("图输入 / 输出"));
    expect(screen.getByText("输入 3")).toBeVisible();
    expect(screen.getByText("连接来源")).toBeVisible();
    expect(screen.getAllByText("Split · 输出 1: a → Split · 输出 2: b")).toHaveLength(2);
    expect(screen.queryByText("float32[1] → float32[1]")).not.toBeInTheDocument();
  });

  it("展示四类计数", () => {
    render(<DiffSummaryPanel summary={summary()} changes={[]} />);
    expect(screen.getByText("变化")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("10")).toBeInTheDocument();
  });

  it("算子类型变化时同时显示左右两个算子", () => {
    render(
      <DiffSummaryPanel
        summary={summary()}
        changes={[
          change({
            op_type_changed: true,
            left_op: "Relu",
            right_op: "LeakyRelu",
          }),
        ]}
      />,
    );
    expect(screen.getByText("Relu")).toBeInTheDocument();
    expect(screen.getByText("LeakyRelu")).toBeInTheDocument();
  });

  it("点击变化条目回调共享 id", () => {
    const onSelect = vi.fn();
    render(
      <DiffSummaryPanel
        summary={summary()}
        changes={[change({ id: "n7" })]}
        onSelectChange={onSelect}
      />,
    );
    screen.getByRole("button").click();
    expect(onSelect).toHaveBeenCalledWith("n7");
  });

  it("新增/删除节点单独成段展示", () => {
    render(
      <DiffSummaryPanel
        summary={summary()}
        changes={[]}
        added={[{ id: "a0", label: "Concat", kind: "operator" }]}
        removed={[{ id: "n0", label: "MatMul", kind: "operator" }]}
      />,
    );
    expect(screen.getByText("新增节点")).toBeInTheDocument();
    expect(screen.getByText("删除节点")).toBeInTheDocument();
    expect(screen.getByText("Concat")).toBeInTheDocument();
    expect(screen.getByText("MatMul")).toBeInTheDocument();
  });

  /**
   * 算子和值节点必须分组展示。
   *
   * 摘要里它们是两套计数（`added` / `added_values`），列表混在一起就会出现
   * 「摘要说新增 6，点开列了 18 条」这种对不上的观感 —— 曾经的真实 bug。
   */
  it("算子与值节点分组展示", () => {
    render(
      <DiffSummaryPanel
        summary={summary({ added_values: 2, removed_values: 1 })}
        changes={[]}
        added={[
          { id: "a0", label: "QuantizeLinear", kind: "operator" },
          { id: "w:scale", label: "scale", kind: "initializer" },
          { id: "in:x", label: "x", kind: "graph_input" },
        ]}
        removed={[{ id: "w:old", label: "old_weight", kind: "initializer" }]}
      />,
    );
    // 算子段只列算子，值节点段只列值节点。
    expect(screen.getByText("新增节点")).toBeInTheDocument();
    expect(screen.getByText("新增值节点")).toBeInTheDocument();
    expect(screen.getByText("删除值节点")).toBeInTheDocument();
    // 摘要里要给出值节点的数量；增/删两组各自带同一句说明。
    expect(screen.getAllByText("图输入 / 输出 / 权重")).toHaveLength(2);
    expect(screen.getByText("old_weight")).toBeInTheDocument();
  });

  it("lists weights separately with added/removed/changed states and consumer navigation", () => {
    const onSelect = vi.fn();
    const onConsumer = vi.fn();
    const onWeight = vi.fn();
    const weights = [
      {
        id: "weight:reorder_token_165",
        name: "reorder_token_165",
        status: "changed" as const,
        verification: "verified" as const,
        sparse_changes: [],
        unverified_sparse_parts: [],
        left: { dataType: "float32", sparse: false, dims: [24, 8, 1, 1], preview: ["1", "2"], hasMore: true },
        right: { dataType: "float32", sparse: false, dims: [24, 8, 1, 1], preview: ["1.5", "2"], hasMore: true },
        consumers: [{ node_id: "n0", op_type: "Conv" }],
      },
      {
        id: "weight:old",
        name: "old_scale",
        status: "removed" as const,
        verification: "verified" as const,
        sparse_changes: [],
        unverified_sparse_parts: [],
        left: { dataType: "float32", sparse: false, dims: [1], preview: ["0.5"], hasMore: false },
        right: null,
        consumers: [],
      },
    ];
    const panelProps = { summary: summary({ added_values: 1, removed_values: 1 }), changes: [], weights };
    const withSelection = (expandedWeightId: string | null) => (
      <DiffSummaryPanel
        {...panelProps}
        expandedWeightId={expandedWeightId}
        added={[{ id: "a0", label: "new_op", kind: "operator" }]}
        removed={[{ id: "n2", label: "gone_op", kind: "operator" }]}
        onSelectChange={onSelect}
        onSelectWeight={onWeight}
        onSelectConsumer={onConsumer}
      />
    );
    const { rerender } = render(withSelection(null));
    // Names only exist in the dedicated weights section, not in node lists.
    fireEvent.click(document.querySelector("details > summary")!);
    const row = screen.getByRole("button", { name: /reorder_token_165/ });
    fireEvent.click(row);
    expect(onWeight).toHaveBeenCalledWith(weights[0].id);
    rerender(withSelection(weights[0].id));
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/数值 \[ 1, 2, … \]/)).toBeInTheDocument();
    expect(screen.getByText(/数值 \[ 1\.5, 2, … \]/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Conv" }));
    expect(onConsumer).toHaveBeenCalledWith("n0");
    rerender(withSelection(weights[1].id));
    expect(screen.getByText("删除权重")).toBeInTheDocument();
    expect(screen.getByText(/数值 \[ 0\.5 \]/)).toBeInTheDocument();
  });

  it("展开新增权重时显示右侧数据", () => {
    render(
      <DiffSummaryPanel
        summary={summary({ added_values: 1 })}
        changes={[]}
        expandedWeightId="weight:new"
        weights={[{
          id: "weight:new",
          name: "new",
          status: "added",
          verification: "verified",
          sparse_changes: [],
          unverified_sparse_parts: [],
          left: null,
          right: { dataType: "float32", sparse: false, dims: [1], preview: ["3"], hasMore: false },
          consumers: [],
        }]}
      />,
    );
    expect(screen.getByText("右")).toBeInTheDocument();
    expect(screen.getByText("数值 [ 3 ]")).toBeInTheDocument();
  });

  it("明确标出无法验证完整内容的权重", () => {
    render(
      <DiffSummaryPanel
        summary={summary({ changed: 0, added: 0, removed: 0 })}
        changes={[]}
        expandedWeightId="weight:external"
        weights={[{
          id: "weight:external",
          name: "external",
          status: "changed",
          verification: "unverified",
          sparse_changes: [],
          unverified_sparse_parts: [],
          left: { dataType: "float32", sparse: false, dims: [1], preview: null, hasMore: false },
          right: { dataType: "float32", sparse: false, dims: [1], preview: null, hasMore: false },
          consumers: [],
        }]}
      />,
    );
    expect(screen.queryByText("在已比较的范围内未发现差异")).not.toBeInTheDocument();
    expect(screen.queryByText("权重变化")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("未验证的权重"));
    expect(screen.getByText("内容未验证")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("已按潜在变化列出");
  });

  it("点击新增节点回传对应 id", () => {
    const onSelect = vi.fn();
    render(
      <DiffSummaryPanel
        summary={summary()}
        changes={[]}
        added={[{ id: "a3", label: "Concat", kind: "operator" }]}
        onSelectChange={onSelect}
      />,
    );
    fireEvent.click(screen.getByText("新增节点"));
    screen.getByRole("button", { name: /Concat/ }).click();
    expect(onSelect).toHaveBeenCalledWith("a3");
  });

  it("展示模型元信息差异", () => {
    render(
      <DiffSummaryPanel
        summary={summary({ meta_notes: [{ kind: "opset", name: "ai.onnx", left: "17", right: "18" }] })}
        changes={[]}
      />,
    );
    expect(screen.getByText(/opset 版本不同/)).toBeInTheDocument();
  });

  it("diff 分区默认折叠，与单模型信息栏一致", () => {
    const onSelect = vi.fn();
    render(
      <DiffSummaryPanel
        summary={summary({ meta_notes: [{ kind: "opset", name: "ai.onnx", left: "17", right: "18" }] })}
        changes={[change({ id: "n7" })]}
        added={[{ id: "a3", label: "Concat", kind: "operator" }]}
        weights={[
          {
            id: "weight:w",
            name: "conv.weight",
            status: "changed",
            verification: "verified",
            sparse_changes: [],
            unverified_sparse_parts: [],
            left: { dataType: "float32", sparse: false, dims: [1], preview: ["1"], hasMore: false },
            right: { dataType: "float32", sparse: false, dims: [1], preview: ["2"], hasMore: false },
            consumers: [],
          },
        ]}
        onSelectChange={onSelect}
      />,
    );

    const groups = [...document.querySelectorAll("details")];
    expect(groups.length).toBeGreaterThan(0);
    expect(groups.every((group) => !group.open)).toBe(true);
    expect(groups.map((group) => group.querySelector("summary")?.textContent)).toEqual(
      expect.arrayContaining(["权重变化1", "模型信息差异1", "节点变化1", "新增节点1"]),
    );
    const weightRow = screen.queryByRole("button", { name: /conv.weight/ });
    expect(weightRow).not.toBeVisible();
    const nodeRow = screen.queryByRole("button", { name: /Concat/ });
    expect(nodeRow).not.toBeVisible();

    // 展开一个分区只显示该分区的内容；其余分区仍保持干净。
    fireEvent.click(screen.getByText("新增节点"));
    expect(groups.find((group) => group.textContent?.includes("新增节点"))?.open).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Concat/ }));
    expect(onSelect).toHaveBeenCalledWith("a3");
    expect(screen.queryByRole("button", { name: /conv.weight/ })).not.toBeVisible();
  });
});


it("keeps large added-node lists bounded and can locate nodes on the last page", () => {
  const onSelectChange = vi.fn();
  const added = Array.from({ length: 102 }, (_, index) => ({ id: "a" + index, label: "Node " + index, kind: "operator" as const }));
  const summary: DiffSummary = { same: 0, changed: 0, added: added.length, removed: 0, added_values: 0, removed_values: 0, graph_issues: 0, empty: false, inputs: [], outputs: [], meta_notes: [], uncompared: [] };
  render(<DiffSummaryPanel summary={summary} added={added} changes={[]} onSelectChange={onSelectChange} />);
  const section = screen.getByText("新增节点").closest("details")!;
  fireEvent.click(section.querySelector("summary")!);
  const list = within(section);
  expect(list.getAllByRole("listitem")).toHaveLength(50);
  fireEvent.click(list.getByRole("button", { name: "下一页" }));
  expect(list.queryByRole("button", { name: "Node 0" })).toBeNull();
  fireEvent.click(list.getByRole("button", { name: "下一页" }));
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  fireEvent.click(list.getByRole("button", { name: "Node 101" }));
  expect(onSelectChange).toHaveBeenCalledWith("a101");
});
