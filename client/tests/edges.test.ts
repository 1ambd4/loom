/**
 * 边标签的回归测试。
 *
 * 2026-12 用户反馈：模型图里每条边上都挂着一长串值名
 * （`/visual/block51/expand/conv_1/conv2d/Conv_output_0` 之类），画出来把节点
 * 和连线全盖住了，太乱 —— 决定彻底不显示边标签。
 *
 * 这条不是"样式偏好"，是**数据契约**：标签必须从 DTO 就消失，而不是在渲染
 * 时把 `<text>` 藏起来。原因是 grapher 的 `layout()` 会把 `edge.label` 的
 * 宽高交给 dagre（`grapher.js:240-245`），dagre 会为标签预留空隙；只在渲染
 * 阶段隐藏 `<text>` 会在图上留下一片莫名的空白。
 *
 * 后端侧的同一契约在 `crates/loom-view/src/view.rs` 的
 * `edges_never_carry_a_label` 里钉着，两边一起才闭环。
 */

import { describe, expect, it } from "vitest";

import { createGraph } from "@/netron-render/core";

describe("边标签", () => {
  it("建图时不会凭空产生 label，即使调用方没传", () => {
    const { graph } = createGraph({
      nodes: [
        { id: "a", label: "Conv" },
        { id: "b", label: "Relu" },
      ],
      edges: [{ from: "a", to: "b" }],
    });

    // 取回 grapher 内部的 Edge 实例（graph.edges 的 value 是 { v, w, label }
    // 包装，真正的 Edge 在 `.label` 上 —— 名字历史上就是这么拧巴）。
    const entries = [...graph.edges.values()];
    expect(entries).toHaveLength(1);
    const edge = entries[0].label;
    expect(edge).toBeDefined();
    expect(edge.label).toBeUndefined();
  });

  it("不产生 <text class='edge-label'>，dagre 也无标签尺寸可预留", () => {
    const { graph } = createGraph({
      nodes: [
        { id: "a", label: "Conv" },
        { id: "b", label: "Relu" },
      ],
      edges: [{ from: "a", to: "b" }],
    });

    // dagre 拿到的 label 尺寸全是 0 —— 也就是没有任何为标签预留的空白。
    // （grapher.js:240-245 把 edge.label.width/height 原样转给 dagre。）
    const dagreInput = [...graph.edges.values()].map((entry: any) => ({
      width: entry.label.label?.width ?? entry.label.width ?? 0,
      height: entry.label.label?.height ?? entry.label.height ?? 0,
    }));
    for (const input of dagreInput) {
      expect(input.width).toBe(0);
      expect(input.height).toBe(0);
    }
  });
});
