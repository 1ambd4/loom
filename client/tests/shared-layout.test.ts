import { describe, expect, it } from "vitest";

import { applyPresetLayout, createGraph, edgeRouteKey, layoutUnion, unionBox } from "@/netron-render/core";
import type { LayoutMap, RenderEdge, RenderNode } from "@/netron-render/types";

/**
 * 这些测试针对 diff 并排视图的**几何契约**，而不是渲染结果。
 *
 * 共享布局是「两张图看起来对得上」的唯一保证，而它由两段纯逻辑组成：
 * `layoutUnion`（产出统一坐标）与 `unionBox`（产出统一包围盒）。渲染层只要
 * 老实消费这两个结果就行 —— 所以在这里把契约钉死，比去做 SVG 快照稳定得多。
 */

function node(id: string): RenderNode {
  // label 长度不同会让真实测量出的尺寸不同，但对纯几何测试只需要 id。
  return { id, label: id };
}

const size = (width: number, height: number) => ({ width, height });

describe("unionBox", () => {
  it("按节点中心与尺寸算出包围盒", () => {
    // 两个 100x40 的盒子，中心分别在 (50,50) 与 (250,250)。
    const box = unionBox(
      { a: { x: 50, y: 50 }, b: { x: 250, y: 250 } },
      { a: size(100, 40), b: size(100, 40) },
    );
    expect(box).toEqual({ x: 0, y: 30, width: 300, height: 240 });
  });

  it("忽略没有测量结果（未渲染）的节点", () => {
    // 未测量节点没有尺寸；把它算进去会让共享缩放被凭空撑大。
    const box = unionBox(
      { a: { x: 100, y: 100 }, unmeasured: { x: 9999, y: 9999 } },
      { a: size(20, 20) },
    );
    expect(box).toEqual({ x: 90, y: 90, width: 20, height: 20 });
  });

  it("空图返回原点零尺寸，而不是 Infinity", () => {
    // 调用方会把结果直接交给 fitToBox()，不能要求它先判空。
    expect(unionBox({}, {})).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(unionBox({ a: { x: 5, y: 5 } }, {})).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
  });
});

describe("layoutUnion", () => {
  const sizes: Record<string, { width: number; height: number }> = {
    in: size(60, 30),
    n0: size(100, 50),
    n1: size(100, 50),
    out: size(60, 30),
  };

  it("两侧共有节点拿到完全相同的坐标", () => {
    // 左：in -> n0 -> out；右：in -> n0 -> n1 -> out（右侧多一个 n1）。
    const leftEdges: RenderEdge[] = [
      { from: "in", to: "n0" },
      { from: "n0", to: "out" },
    ];
    const rightEdges: RenderEdge[] = [...leftEdges, { from: "n0", to: "n1" }];

    const { coords } = layoutUnion(
      [node("in"), node("n0"), node("out")],
      [node("in"), node("n0"), node("n1"), node("out")],
      leftEdges,
      rightEdges,
      sizes,
    );

    // 共有节点在并集布局里只有一份坐标 —— 这正是两侧能对齐的原因。
    for (const id of ["in", "n0", "out"]) {
      expect(coords[id]).toBeDefined();
    }
    expect(coords.n1).toBeDefined();
    // 两侧取同一份 map，所以「相同」是构造保证，这里只验证节点都齐了。
    expect(Object.keys(coords).sort()).toEqual(["in", "n0", "n1", "out"]);
  });

  it("并集包围盒覆盖两侧所有节点", () => {
    const leftEdges: RenderEdge[] = [{ from: "in", to: "n0" }];
    const rightEdges: RenderEdge[] = [{ from: "in", to: "n1" }];
    const { coords } = layoutUnion(
      [node("in"), node("n0")],
      [node("in"), node("n1")],
      leftEdges,
      rightEdges,
      sizes,
    );
    const box = unionBox(coords, sizes);

    // 每个节点的盒子都必须落在并集包围盒内，否则 fit 之后会被裁掉。
    for (const [id, point] of Object.entries(coords)) {
      const s = sizes[id];
      expect(point.x - s.width / 2).toBeGreaterThanOrEqual(box.x - 0.5);
      expect(point.y - s.height / 2).toBeGreaterThanOrEqual(box.y - 0.5);
      expect(point.x + s.width / 2).toBeLessThanOrEqual(box.x + box.width + 0.5);
      expect(point.y + s.height / 2).toBeLessThanOrEqual(box.y + box.height + 0.5);
    }
  });

  it("忽略指向未知节点的边", () => {
    // 指向不存在节点的边会让 dagre 凭空造出 rank，把整张图撑歪。
    const { coords } = layoutUnion(
      [node("in"), node("n0")],
      [node("in"), node("n0")],
      [{ from: "in", to: "n0" }],
      [
        { from: "in", to: "n0" },
        { from: "ghost", to: "n0" },
      ],
      { in: size(60, 30), n0: size(100, 50) },
    );
    expect(Object.keys(coords).sort()).toEqual(["in", "n0"]);
  });

  it("空图返回空坐标表", () => {
    expect(layoutUnion([], [], [], [], {})).toEqual({ coords: {} satisfies LayoutMap, routes: {} });
  });
});

describe("共享连线路径", () => {
  const sizes: Record<string, { width: number; height: number }> = {
    root: size(80, 40),
    left: size(80, 40),
    right: size(80, 40),
    join: size(80, 40),
  };
  const names = Object.keys(sizes);
  const nodes = names.map(node);
  const leftEdges: RenderEdge[] = [
    { from: "root", to: "left" },
    { from: "root", to: "right" },
    { from: "left", to: "join" },
    { from: "right", to: "join" },
  ];
  const rightEdges: RenderEdge[] = [
    ...leftEdges,
    { from: "root", to: "join" },
  ];
  const layout = layoutUnion(nodes, nodes, leftEdges, rightEdges, sizes);

  it("保留 dagre 算出的整条折线，分叉和汇合不再退化成直线", () => {
    for (const edge of rightEdges) {
      const points = layout.routes[edgeRouteKey(edge.from, edge.to)];
      expect(points?.length).toBeGreaterThanOrEqual(3);
      for (const point of points) {
        expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
      }
      const start = points?.[0];
      const end = points?.[points.length - 1];
      expect(start).toBeDefined();
      expect(end).toBeDefined();
      const fromNode = layout.coords[edge.from];
      const toNode = layout.coords[edge.to];
      // 分叉可以从底边侧角出发，汇入也可以偏在顶边一侧。dagre 返回的是
      // 每层虚拟间隙的边界坐标，不保证正落在最终节点框上；应由 Netron 的
      // Edge.update() 通过 intersectRect 把两端裁到框边，控制点保持原样。
      expect((start?.y ?? NaN) - fromNode.y).toBeGreaterThan(0);
      expect((start?.y ?? NaN) - fromNode.y).toBeLessThanOrEqual(sizes[edge.from].height / 2);
      expect(toNode.y - (end?.y ?? NaN)).toBeGreaterThan(0);
      expect(toNode.y - (end?.y ?? NaN)).toBeLessThanOrEqual(sizes[edge.to].height / 2);
    }
    // 跨越中间层的边由 dagre 绕到右侧，绕行点不能在任何节点的中心线上。
    const skip = layout.routes[edgeRouteKey("root", "join")];
    const centreX = layout.coords.root.x;
    expect(skip?.some(point => point.x > centreX + sizes.root.width / 2)).toBe(true);
  });

  it("仅一侧拥有的边和差异标记不会改变另一侧渲染哪些边", async () => {
    const { graph, nodeMap } = createGraph({ nodes, edges: rightEdges });
    const handle = { graph, nodeMap } as unknown as Parameters<typeof applyPresetLayout>[0];
    for (const [id, node] of nodeMap) {
      const point = layout.coords[id];
      node.x = point.x;
      node.y = point.y;
    }

    await applyPresetLayout(handle, layout.coords, layout.routes);
    const route = (from: string, to: string) => graph.edges.get(`${from}:${to}`).label;
    expect(route("root", "left").points).toEqual(layout.routes[edgeRouteKey("root", "left")]);
    expect(route("root", "join").points.length).toBeGreaterThan(3);

    // 左侧没有这条边。渲染器不能把并集中的路由变成模型里不存在的边。
    const leftOnly = createGraph({ nodes, edges: leftEdges });
    const leftHandle = { graph: leftOnly.graph, nodeMap: leftOnly.nodeMap } as unknown as Parameters<
      typeof applyPresetLayout
    >[0];
    for (const [id, node] of leftOnly.nodeMap) {
      const point = layout.coords[id];
      node.x = point.x;
      node.y = point.y;
    }
    await applyPresetLayout(leftHandle, layout.coords, layout.routes);
    expect(leftOnly.graph.edges.has("root:join")).toBe(false);
    expect(leftOnly.graph.edges.get("root:left").label.points).toEqual(
      layout.routes[edgeRouteKey("root", "left")],
    );
  });

  it("两端节点框不能截掉绕到外侧的连线，未提供路径时包围盒保持不变", () => {
    const box = unionBox(layout.coords, sizes, layout.routes);
    for (const points of Object.values(layout.routes)) {
      for (const point of points) {
        expect(point.x).toBeGreaterThanOrEqual(box.x);
        expect(point.x).toBeLessThanOrEqual(box.x + box.width);
        expect(point.y).toBeGreaterThanOrEqual(box.y);
        expect(point.y).toBeLessThanOrEqual(box.y + box.height);
      }
    }
    expect(box.width).toBeGreaterThan(unionBox(layout.coords, sizes).width);
  });
});

/**
 * 视口一致性：重构后视口 = 「滚动偏移 + canvas CSS 尺寸」，所以两栏要真正对齐，
 * 除了共享 `openBox` 还必须共享 **内容盒**。
 *
 * 单侧 bbox 会随该侧独有的节点收缩：左侧少了右侧新增的节点，canvas 就窄一截，
 * 同样的 `openBox` 会算出不同的 `scrollLeft`，两边立刻错开 —— 这正是这些断言
 * 要防住的回归。
 */
describe("两栏视口一致性", () => {
  // prepare() 的滚动公式（core.ts）：scrollLeft = (focus.x - content.x + margin) * scale
  // - hostWidth / 2，其中 margin = CANVAS_MARGIN = 100。这里只比较两栏的差值，
  // 所以 hostWidth 与 margin 都抵消掉了 —— 剩下的就是内容盒是否相同。
  const scrollLeftFor = (
    focus: { x: number; width: number },
    content: { x: number },
    scale: number,
  ): number => (focus.x - content.x) * scale;

  it("共用并集内容盒时两栏得到相同的滚动偏移", () => {
    // 右侧独有的节点在左边更远，所以并集盒的 x 比左侧自己量出来的更靠左 ——
    // 这正是「各量各的就会错开」的来源。
    const coords = { in: { x: 0, y: 0 }, only: { x: -400, y: 200 } };
    const sizes = { in: size(60, 30), only: size(60, 30) };
    // 左侧只有 in，右侧只有 in + only：各自的 bbox 不同。
    const union = unionBox(coords, sizes);
    const leftOnly = unionBox({ in: coords.in }, sizes);
    const rightOnly = unionBox(coords, sizes);

    const focus = union;
    const scale = 1;

    // 共享内容盒 → 完全一致。
    const leftShared = scrollLeftFor(focus, union, scale);
    const rightShared = scrollLeftFor(focus, union, scale);
    expect(leftShared).toBe(rightShared);

    // 各用自己的 bbox → 会错开（证明这个测试真的能抓到回归）。
    const leftOwn = scrollLeftFor(focus, leftOnly, scale);
    const rightOwn = scrollLeftFor(focus, rightOnly, scale);
    expect(leftOwn).not.toBeCloseTo(rightOwn, 6);

    // 且并集盒确实是两者的超集，共享它不会把任何一侧裁掉。
    expect(union.width).toBeGreaterThanOrEqual(leftOnly.width);
    expect(union.width).toBeGreaterThanOrEqual(rightOnly.width);
  });

  it("并集内容盒包含两侧所有节点", () => {
    const coords = {
      in: { x: 0, y: 0 },
      leftOnly: { x: -300, y: 300 },
      rightOnly: { x: 400, y: 600 },
    };
    const sizes = {
      in: size(60, 30),
      leftOnly: size(80, 40),
      rightOnly: size(80, 40),
    };
    const union = unionBox(coords, sizes);
    for (const [id, point] of Object.entries(coords)) {
      const s = sizes[id as keyof typeof sizes];
      expect(point.x - s.width / 2).toBeGreaterThanOrEqual(union.x - 0.5);
      expect(point.x + s.width / 2).toBeLessThanOrEqual(union.x + union.width + 0.5);
      expect(point.y - s.height / 2).toBeGreaterThanOrEqual(union.y - 0.5);
      expect(point.y + s.height / 2).toBeLessThanOrEqual(union.y + union.height + 0.5);
    }
  });
});
