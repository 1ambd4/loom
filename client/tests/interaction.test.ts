/**
 * Tests for `attachInteraction` — the pan/zoom pointer layer.
 *
 * These run against a real `GraphHandle` (`createHandle`) rather than a stub:
 * the whole point of the layer is that it drives the handle's viewport
 * correctly, and a mock would happily agree with a broken implementation.
 *
 * The viewport is now a scroll offset plus a CSS size, not a `<g>` transform, so
 * the observable state is read back from `host.scrollLeft/scrollTop` and
 * `canvas.style.width/height` — the same values the browser renders from.
 *
 * `getBBox()` is faked by `tests/setup.ts`, so `prepare()`/`fit()` produce a real
 * canvas size without needing a layout engine.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createGraph, createHandle } from "@/netron-render/core";
import type { GraphHandle } from "@/netron-render/core";
import { createViewportSync } from "@/netron-render/viewportSync";
import { attachInteraction } from "@/netron-render/interaction";

/**
 * Snapshot of the viewport: zoom plus scroll offset plus canvas size.
 *
 * `host.scrollLeft`/`scrollTop` are set by jsdom as plain numbers (no clamping),
 * so they are a faithful read-back of what the component wrote.
 */
function viewportOf(handle: GraphHandle): {
  scale: number;
  scrollLeft: number;
  scrollTop: number;
  width: number;
} {
  return {
    scale: handle.getScale(),
    scrollLeft: handle.host.scrollLeft,
    scrollTop: handle.host.scrollTop,
    width: Number.parseFloat(handle.canvas.style.width),
  };
}

/**
 * A handle backed by a host with a fixed size.
 *
 * `clientWidth`/`clientHeight` come from the host fallback in `core.ts`; jsdom
 * reports 0 for both, so they are defined explicitly — otherwise `fitToBox()`
 * takes its "zero-sized viewport" branch and resets to 1:1.
 */
function makeHandle(
  options: Parameters<typeof attachInteraction>[1] = {},
): { handle: GraphHandle; host: HTMLDivElement; detach: () => void } {
  const host = document.createElement("div");
  host.style.width = "800px";
  host.style.height = "600px";
  Object.defineProperty(host, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: 600, configurable: true });
  document.body.appendChild(host);

  const { graph, nodeMap } = createGraph({
    nodes: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
    edges: [{ from: "a", to: "b" }],
  });
  const handle = createHandle(graph, nodeMap, host);
  // `prepare()` is what sizes the canvas and establishes the scrollable content;
  // without it the viewport is 1:1 at offset 0 and every pan has nowhere to go.
  handle.prepare();
  const detach = attachInteraction(handle, options);
  return { handle, host, detach };
}

/** jsdom has no layout, so give every wheel/pointer event a deterministic box. */
function stubRect(element: Element, left = 0, top = 0): void {
  element.getBoundingClientRect = () =>
    ({
      x: left,
      y: top,
      left,
      top,
      right: left + 800,
      bottom: top + 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    }) as DOMRect;
}

function wheel(
  deltaY: number,
  clientX = 400,
  clientY = 300,
  deltaMode = 0,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {},
): WheelEvent {
  return new WheelEvent("wheel", {
    deltaY,
    deltaMode,
    clientX,
    clientY,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
}

function pointer(type: string, clientX: number, clientY: number, extra: PointerEventInit = {}): Event {
  // jsdom does not ship PointerEvent; a MouseEvent with the pointer fields is
  // enough — the handler only reads button/pointerId/clientX/clientY.
  const event = new MouseEvent(type, {
    clientX,
    clientY,
    bubbles: true,
    cancelable: true,
    ...(extra as MouseEventInit),
  });
  Object.defineProperties(event, {
    pointerId: { value: extra.pointerId ?? 1, configurable: true },
    button: { value: extra.button ?? 0, configurable: true },
  });
  return event;
}

describe("attachInteraction", () => {
  let cleanup: Array<() => void> = [];

  beforeEach(() => {
    cleanup = [];
  });

  afterEach(() => {
    for (const fn of cleanup) fn();
    document.body.replaceChildren();
  });

  it("links native scrolling both ways without echoing delayed scroll events", () => {
    const sync = createViewportSync();
    const left = makeHandle();
    const right = makeHandle();
    const adjusted = vi.fn();
    const disconnect = sync.connect(right.handle, adjusted);
    cleanup.push(sync.connect(left.handle, vi.fn()), disconnect, left.detach, right.detach);
    left.host.scrollTop = 420;
    left.host.scrollLeft = 53;
    left.host.dispatchEvent(new Event("scroll"));
    expect(viewportOf(right.handle)).toEqual(viewportOf(left.handle));
    expect(adjusted).toHaveBeenLastCalledWith(true);

    adjusted.mockClear();
    right.host.dispatchEvent(new Event("scroll"));
    expect(adjusted).not.toHaveBeenCalled();
    right.host.scrollTop = 219;
    right.host.dispatchEvent(new Event("scroll"));
    expect(left.host.scrollTop).toBe(219);

    disconnect();
    left.host.scrollTop = 16;
    left.host.dispatchEvent(new Event("scroll"));
    expect(right.host.scrollTop).toBe(219);
  });

  it("mirrors pointer zoom and drag, including when a peer joins late", () => {
    const sync = createViewportSync();
    const left = makeHandle({ onUserViewportChange: () => sync.publish(left.handle, true) });
    const right = makeHandle({ onUserViewportChange: () => sync.publish(right.handle, true) });
    cleanup.push(left.detach, right.detach, sync.connect(left.handle, vi.fn()));
    left.host.dispatchEvent(wheel(-100, 100, 50, 0, { ctrlKey: true }));
    const adjusted = vi.fn();
    cleanup.push(sync.connect(right.handle, adjusted));
    expect(adjusted).toHaveBeenCalledWith(true);
    expect(viewportOf(right.handle)).toEqual(viewportOf(left.handle));

    const before = left.handle.getScale();
    right.host.dispatchEvent(wheel(50, 210, 115, 0, { ctrlKey: true }));
    expect(left.handle.getScale()).toBeLessThan(before);
    expect(viewportOf(right.handle)).toEqual(viewportOf(left.handle));
    const top = right.host.scrollTop;
    right.host.dispatchEvent(pointer("pointerdown", 120, 110));
    right.host.dispatchEvent(pointer("pointermove", 80, 50));
    expect(left.host.scrollTop).toBe(top + 60);
    expect(viewportOf(right.handle)).toEqual(viewportOf(left.handle));
  });

  it("a plain wheel is left to native scrolling and does not zoom", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    const before = viewportOf(handle);
    const event = wheel(-100);
    handle.host.dispatchEvent(event);

    expect(handle.getScale()).toBe(before.scale);
    // jsdom has no scroll engine, so the observable contract is "we did not
    // intercept it": an uncancelled wheel is exactly what lets the real webview
    // scroll the container natively (with momentum and platform speed).
    expect(event.defaultPrevented).toBe(false);
  });

  it("plain wheel scrolling marks the viewport as user-positioned", () => {
    const spy = vi.fn();
    const { handle, detach } = makeHandle({ onUserViewportChange: spy });
    cleanup.push(detach, () => handle.destroy());

    // The scroll itself is native, so the pane must still hear about it —
    // otherwise a resize would snap the view back to the opening fit right after
    // the user scrolled.
    handle.host.dispatchEvent(wheel(100));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("ctrl+wheel zooms in and ctrl+wheel back zooms out", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    expect(handle.getScale()).toBe(1);
    // Negative deltaY = scroll up = zoom in, matching every map/CAD tool.
    handle.host.dispatchEvent(wheel(-100, 400, 300, 0, { ctrlKey: true }));
    expect(handle.getScale()).toBeGreaterThan(1);
    const zoomedIn = handle.getScale();

    handle.host.dispatchEvent(wheel(100, 400, 300, 0, { ctrlKey: true }));
    expect(handle.getScale()).toBeLessThan(zoomedIn);
  });

  it("⌘+wheel zooms too, for macOS muscle memory", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    const before = handle.getScale();
    handle.host.dispatchEvent(wheel(-100, 400, 300, 0, { metaKey: true }));
    expect(handle.getScale()).toBeGreaterThan(before);
  });

  it("clamps zoom instead of running away", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    for (let i = 0; i < 100; i += 1) {
      handle.host.dispatchEvent(wheel(-1000, 400, 300, 0, { ctrlKey: true }));
    }
    expect(handle.getScale()).toBeLessThanOrEqual(4);

    for (let i = 0; i < 300; i += 1) {
      handle.host.dispatchEvent(wheel(1000, 400, 300, 0, { ctrlKey: true }));
    }
    expect(handle.getScale()).toBeGreaterThanOrEqual(0.05);
  });

  it("ctrl+wheel zoom is anchored on the pointer, not the pane centre", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());
    stubRect(handle.host);

    // Point at (200, 100) — up-left of centre. Zooming in about that point must
    // keep the graph coordinate under the cursor fixed.
    //
    // With the scroll-container viewport, the graph point under the cursor is
    // `(scrollLeft + cursorX) / scale`; the invariant is that this does not move.
    const anchorX = 200;
    const anchorY = 100;
    const before = viewportOf(handle);
    const graphXBefore = (before.scrollLeft + anchorX) / before.scale;
    const graphYBefore = (before.scrollTop + anchorY) / before.scale;

    handle.host.dispatchEvent(wheel(-100, anchorX, anchorY, 0, { ctrlKey: true }));

    const after = viewportOf(handle);
    const graphXAfter = (after.scrollLeft + anchorX) / after.scale;
    const graphYAfter = (after.scrollTop + anchorY) / after.scale;

    expect(after.scale).toBeGreaterThan(before.scale);
    expect(graphXAfter).toBeCloseTo(graphXBefore, 6);
    expect(graphYAfter).toBeCloseTo(graphYBefore, 6);
  });

  it("ctrl+wheel is preventDefault-ed so the webview never page-zooms", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    const event = wheel(-100, 400, 300, 0, { ctrlKey: true });
    handle.host.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("left-drag pans by the pointer delta", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    const before = viewportOf(handle);
    // Drag up-left so the scroll offset grows; dragging the other way would want
    // a negative offset, which a real browser clamps to 0.
    handle.host.dispatchEvent(pointer("pointerdown", 300, 300));
    handle.host.dispatchEvent(pointer("pointermove", 260, 270));
    const after = viewportOf(handle);

    expect(after.scrollLeft).toBeCloseTo(before.scrollLeft + 40, 6);
    expect(after.scrollTop).toBeCloseTo(before.scrollTop + 30, 6);
    // A pan must not change the zoom level.
    expect(after.scale).toBe(before.scale);
  });

  it("sub-threshold jitter does not pan and does not eat the click", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    let clicked = 0;
    handle.host.addEventListener("click", () => {
      clicked += 1;
    });

    const before = viewportOf(handle);
    handle.host.dispatchEvent(pointer("pointerdown", 100, 100));
    handle.host.dispatchEvent(pointer("pointermove", 101, 101));
    handle.host.dispatchEvent(pointer("pointerup", 101, 101));
    handle.host.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(viewportOf(handle).scrollLeft).toBe(before.scrollLeft);
    expect(clicked).toBe(1);
  });

  it("keeps a plain click targeting the node and captures only once a drag starts", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    // Mirror the browser's pointer-capture contract: captured events retarget
    // to the capture element. Capturing on pointerdown makes the following
    // `click` target the host container, which has no node id to select.
    const node = document.createElementNS("http://www.w3.org/2000/svg", "g");
    node.setAttribute("class", "node");
    node.setAttribute("data-node-id", "n7");
    handle.origin.appendChild(node);
    let captured: Element | null = null;
    let pointerId = 0;
    const capture = (id: number): void => {
      captured = handle.host;
      pointerId = id;
    };
    const release = (id: number): void => {
      if (pointerId === id) captured = null;
    };
    Object.assign(handle.host, { setPointerCapture: capture, releasePointerCapture: release });

    let target: Element | null = null;
    handle.host.addEventListener("click", (event) => {
      target = captured ?? (event.target as Element);
    });

    node.dispatchEvent(pointer("pointerdown", 100, 100));
    expect(captured).toBeNull();

    handle.host.dispatchEvent(pointer("pointerup", 100, 100));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(target).toBe(node);
    expect(node.getAttribute("data-node-id")).toBe("n7");

    // Crossing the drag threshold starts capture for the rest of the gesture;
    // the pointermove is delivered to the document handler even without host
    // targeting, so the viewport moves before capture is active.
    handle.host.dispatchEvent(pointer("pointerdown", 100, 100));
    node.dispatchEvent(pointer("pointermove", 110, 100));
    expect(captured).toBe(handle.host);
    handle.host.dispatchEvent(pointer("pointerup", 110, 100));
    expect(captured).toBeNull();
  });

  it("a real drag swallows the click that follows it", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    let clicked = 0;
    handle.host.addEventListener("click", () => {
      clicked += 1;
    });

    handle.host.dispatchEvent(pointer("pointerdown", 100, 100));
    handle.host.dispatchEvent(pointer("pointermove", 200, 200));
    handle.host.dispatchEvent(pointer("pointerup", 200, 200));
    handle.host.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(clicked).toBe(0);
  });

  it("only the left button starts a drag", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(detach, () => handle.destroy());

    const before = viewportOf(handle);
    handle.host.dispatchEvent(pointer("pointerdown", 100, 100, { button: 2 }));
    handle.host.dispatchEvent(pointer("pointermove", 200, 200));
    expect(viewportOf(handle).scrollLeft).toBe(before.scrollLeft);
  });

  it("detaching stops all interaction", () => {
    const { handle, detach } = makeHandle();
    cleanup.push(() => handle.destroy());

    detach();
    const before = viewportOf(handle);
    handle.host.dispatchEvent(wheel(-100, 400, 300, 0, { ctrlKey: true }));
    handle.host.dispatchEvent(pointer("pointerdown", 100, 100, { pointerId: 7 }));
    handle.host.dispatchEvent(pointer("pointermove", 200, 200, { pointerId: 7 }));

    expect(viewportOf(handle)).toEqual(before);
  });

  it("reports user viewport changes for wheel and drag, but not for clicks", () => {
    const spy = vi.fn();
    const host = document.createElement("div");
    host.style.width = "800px";
    host.style.height = "600px";
    Object.defineProperty(host, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(host, "clientHeight", { value: 600, configurable: true });
    document.body.appendChild(host);

    const { graph, nodeMap } = createGraph({ nodes: [{ id: "a", label: "A" }], edges: [] });
    const handle = createHandle(graph, nodeMap, host);
    Object.defineProperty(handle.svg, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(handle.svg, "clientHeight", { value: 600, configurable: true });
    const detach = attachInteraction(handle, { onUserViewportChange: spy });
    cleanup.push(detach, () => handle.destroy());

    // A click (press + release without movement) is not a viewport change.
    handle.host.dispatchEvent(pointer("pointerdown", 100, 100));
    handle.host.dispatchEvent(pointer("pointerup", 100, 100));
    expect(spy).not.toHaveBeenCalled();

    handle.host.dispatchEvent(wheel(-100));
    expect(spy).toHaveBeenCalledTimes(1);

    handle.host.dispatchEvent(pointer("pointerdown", 100, 100));
    handle.host.dispatchEvent(pointer("pointermove", 200, 200));
    handle.host.dispatchEvent(pointer("pointerup", 200, 200));
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("opens on a readable input box instead of framing a huge union rank", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    Object.defineProperty(host, "clientWidth", { value: 468, configurable: true });
    Object.defineProperty(host, "clientHeight", { value: 649, configurable: true });
    const { graph, nodeMap } = createGraph({ nodes: [{ id: "input", label: "input" }], edges: [] });
    const handle = createHandle(graph, nodeMap, host);
    cleanup.push(() => handle.destroy());
    for (const node of nodeMap.values()) {
      node.x = 67776;
      node.y = 29;
      node.width = 132;
      node.height = 43;
    }
    const fullGraph = { x: 0, y: 0, width: 71842, height: 52153 };
    const opening = { x: 67710, y: 7.5, width: 132, height: 43 };

    // An old rank-wide focus must not override the shared input box.
    handle.setOpeningBox(opening);
    handle.prepare(fullGraph, null, fullGraph);
    expect(handle.getScale()).toBe(1);
    // jsdom lacks scroll clamping: assert the requested position, which the
    // real browser clamps against the canvas bounds. The input keeps 40 px
    // above it and is horizontally centred within the viewport.
    expect(handle.host.scrollTop).toBeCloseTo(7.5 + 100 - 40, 6);
    expect(handle.host.scrollLeft).toBeCloseTo(67710 + 66 + 100 - 234, 6);

    // Reset restores this input view, while the full graph remains reachable.
    handle.panBy(-100, 1000);
    handle.zoomBy(0.5);
    expect(handle.getScale()).toBeLessThan(1);
    handle.resetZoom();
    expect(handle.getScale()).toBe(1);
    expect(handle.host.scrollTop).toBeCloseTo(7.5 + 100 - 40, 6);
    expect(handle.canvas.style.width).toBe(`${fullGraph.width + 200}px`);

    // A narrower pane and an oversized input box lower the zoom to keep it visible.
    Object.defineProperty(host, "clientWidth", { value: 500, configurable: true });
    handle.setOpeningBox({ x: 0, y: 0, width: 600, height: 43 });
    handle.prepare(null, null, fullGraph);
    // 500 px viewport with 40 px margins each side: 420 / 600.
    expect(handle.getScale()).toBeCloseTo(0.7, 8);
  });

  it("exposes minimap geometry and pans to a graph point without changing zoom", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    Object.defineProperty(host, "clientWidth", { value: 400, configurable: true });
    Object.defineProperty(host, "clientHeight", { value: 300, configurable: true });
    const { graph, nodeMap } = createGraph({
      nodes: [{ id: "a", label: "A" }],
      edges: [],
    });
    const handle = createHandle(graph, nodeMap, host);
    cleanup.push(() => handle.destroy());
    const content = { x: 0, y: 0, width: 1000, height: 2000 };
    handle.prepare({ x: 500, y: 0, width: 1, height: 1 }, 1, content);
    handle.zoomBy(0.5);
    const scale = handle.getScale();

    handle.panTo({ x: 500, y: 1500 });
    expect(handle.getScale()).toBe(scale);
    const snapshot = handle.getViewportSnapshot();
    expect(snapshot?.content).toEqual(content);
    expect(snapshot?.visible.x).toBeCloseTo(100);
    expect(snapshot?.visible.y).toBeCloseTo(1200);
    expect(snapshot?.visible.width).toBeCloseTo(800);
    expect(snapshot?.visible.height).toBeCloseTo(600);
    expect((snapshot?.visible.x ?? 0) + (snapshot?.visible.width ?? 0) / 2).toBeCloseTo(
      500,
    );
    expect((snapshot?.visible.y ?? 0) + (snapshot?.visible.height ?? 0) / 2).toBeCloseTo(
      1500,
    );
  });

  it("leaves single-model opening and input-less graph fallback unchanged", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    Object.defineProperty(host, "clientWidth", { value: 468, configurable: true });
    Object.defineProperty(host, "clientHeight", { value: 649, configurable: true });
    const { graph, nodeMap } = createGraph({
      nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
      edges: [{ from: "a", to: "b" }],
    });
    const handle = createHandle(graph, nodeMap, host);
    cleanup.push(() => handle.destroy());
    for (const node of nodeMap.values()) {
      node.width = 100;
      node.height = 50;
    }
    nodeMap.get("a")!.x = 0;
    nodeMap.get("a")!.y = 0;
    nodeMap.get("b")!.x = 0;
    nodeMap.get("b")!.y = 200;
    const fullGraph = { x: -5000, y: 0, width: 10000, height: 52153 };
    handle.prepare(null, null, fullGraph);
    expect(handle.getScale()).toBe(1);
    // jsdom's getBBox stub is fixed at 14x8, while real text measurement
    // supplies the node's extent. The requested scroll uses that stub box.
    expect(handle.host.scrollLeft).toBeGreaterThan(0);
    // The diff fallback supplies the shared front-rank box explicitly.
    handle.prepare({ x: -50, y: -25, width: 100, height: 50 }, null, fullGraph);
    expect(handle.getScale()).toBe(1);
    expect(handle.host.scrollLeft).toBeGreaterThan(0);
  });
});
