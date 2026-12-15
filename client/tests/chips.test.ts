/**
 * 参数 chip（Netron 的 weight / constant 小标签）渲染契约。
 *
 * 后端 `RenderNode.chips` 是「该算子的常量输入」，与 `args`（属性）相互独立。
 * 渲染规则对齐 Netron：
 * - chip 行与 args 行共用同一个 `node.list()` block，chip 在前；
 * - 形状文本（以 `〈` 开头）**不带等号**，名字加粗（grapher 的默认行为）；
 * - 标量数值保留 `name = value`；
 * - args 展示时一律 `name = value`，默认不展示；
 * - chips 与可见 args 都为空时不创建 list block。
 *
 * 这里直接 `createNode()` 后 `build()` 出 DOM 再断言文本，不经过测量/布局 ——
 * 要钉的是文本契约，不是几何。
 */

import { describe, expect, it } from "vitest";

import { createNode } from "@/netron-render/core";

/** 建一个 `<svg>` 作宿主，把节点 DOM 建出来，返回参数行元素列表。 */
function buildArgumentRows(
  spec: Parameters<typeof createNode>[0],
  showAttributes = true,
): Element[] {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  document.body.appendChild(svg);
  const node = createNode(spec, showAttributes);
  node.build(document, svg);
  return [...svg.querySelectorAll(".node-argument")];
}

/** 一行的可读文本（SVG `<text>` 的 textContent 即名字 + 值拼接）。 */
function rowText(row: Element): string {
  return (row.textContent ?? "").replace(/\u00a0/g, " ").trim();
}

describe("参数 chip", () => {
  it("chip 行排在 args 之前，形状 chip 无等号，args 有等号", () => {
    const rows = buildArgumentRows({
      id: "n0",
      label: "Conv",
      chips: [
        ["W", "〈3×3×1×1〉"],
        ["B", "〈3×3〉"],
      ],
      args: [["kernel", "3"]],
    });

    expect(rows).toHaveLength(3);
    expect(rowText(rows[0])).toContain("W");
    expect(rowText(rows[0])).toContain("〈3×3×1×1〉");
    expect(rowText(rows[0])).not.toContain("=");
    expect(rowText(rows[1])).toContain("〈3×3〉");
    expect(rowText(rows[1])).not.toContain("=");
    // args 仍然走 `name = value`，而且没有被 chip 顶掉。
    expect(rowText(rows[2])).toContain("kernel = 3");

    // 无等号时 grapher 会把名字渲染成粗体（`separator.trim() !== '='`）。
    const nameTspan = rows[0].querySelector("tspan");
    expect(nameTspan?.textContent).toBe("W");
    expect((nameTspan as SVGElement).style.fontWeight).toBe("bold");
  });

  it("标量常量 chip 保留 `name = value`", () => {
    const rows = buildArgumentRows({
      id: "n1",
      label: "Mul",
      chips: [["alpha", "0.5"]],
    });

    expect(rows).toHaveLength(1);
    expect(rowText(rows[0])).toContain("alpha = 0.5");
  });

  it("没有 chips 也没有 args 时不创建 list block", () => {
    const rows = buildArgumentRows({ id: "n2", label: "Relu" });
    expect(rows).toHaveLength(0);
  });

  it("默认隐藏属性但保留权重和常量 chips", () => {
    const spec: Parameters<typeof createNode>[0] = {
      id: "conv",
      label: "Conv",
      chips: [["W", "〈3×3×1×1〉"]],
      args: [["kernel", "3"], ["group", "1"]],
    };
    expect(buildArgumentRows(spec, false).map(rowText)).toEqual([
      "W〈3×3×1×1〉",
    ]);
    expect(buildArgumentRows(spec, true).map(rowText)).toEqual([
      "W〈3×3×1×1〉",
      "kernel = 3",
      "group = 1",
    ]);
  });

  it("默认 createNode 不创建属性列表，仅隐藏属性时也不创建空列表", () => {
    const spec: Parameters<typeof createNode>[0] = {
      id: "relu",
      label: "Relu",
      args: [["alpha", "0.1"]],
    };
    expect(buildArgumentRows(spec, false)).toHaveLength(0);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    document.body.appendChild(svg);
    const node = createNode(spec);
    node.build(document, svg);
    expect(svg.querySelectorAll(".node-argument")).toHaveLength(0);
    expect(svg.textContent).toContain("Relu");
    expect(svg.textContent).not.toContain("alpha");
    svg.remove();
  });

  it("marks only changed weight chips without changing their measured text", () => {
    const rows = buildArgumentRows({
      id: "n3",
      label: "Conv",
      chips: [["W", "〈3×3×1×1〉"], ["B", "〈8〉"]],
      weightStatus: ["same", "changed"],
      args: [["group", "1"]],
    });
    expect(rows[0].classList.contains("weight-changed")).toBe(false);
    expect(rows[1].classList.contains("weight-changed")).toBe(true);
    expect(rows[1].querySelector("title")?.textContent).toContain("变化 · B");
    expect(rows[1].textContent).toContain("B");
    expect(rows[1].textContent).toContain("〈8〉");
    expect(rows[2].classList.contains("weight-changed")).toBe(false);
  });
});
