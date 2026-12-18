/**
 * DOM / layout engine for the vendored Netron grapher kernel.
 *
 * This module owns everything that touches the DOM; `NetronGraph.tsx` only
 * mounts a host `<div>` and delegates here. Keeping it React-free also makes the
 * measurement/layout helpers usable headlessly (tests, image export).
 *
 * Contract notes — all hard-won, see `doc/research/01-netron-render.md`:
 *
 * - `graph.options = { direction }` MUST be set before `layout()`; `layout()`
 *   dereferences `this.options.direction` and throws a TypeError otherwise.
 * - `grapher.Edge`'s constructor only assigns `from`/`to`. `edge.v` / `edge.w`
 *   (the graph keys) must be assigned by hand.
 * - `header.add(null, classes)` + `entry.content = label`, and `list.add(item)`
 *   must be called explicitly — `list.argument()` only constructs the item.
 * - `graph.build(document, origin)` requires an explicit `origin` here, because
 *   grapher otherwise falls back to `document.getElementById('origin')`.
 * - `getBBox()` silently returns a bogus 14x8 for unrendered text. The host
 *   element MUST be on screen (not `display:none`, not detached) while
 *   measuring — that is why `buildAndMeasure()` waits for fonts and a couple of
 *   animation frames first. Callers must not hide the graph with
 *   `display:none`; use `visibility:hidden` or off-screen positioning instead.
 * - SVG `url(#id)` references resolve document-wide, so two graphs on one page
 *   collide on the three `#arrowhead*` markers. `isolateMarkers()` renames them
 *   per graph and re-points the rules through a scoped `<style>`.
 * - `graph.build()` appends, it never clears `origin`; always build into a fresh
 *   `<svg>` (one handle per effect run).
 * - This module imports the two stylesheets its measurements depend on, so any
 *   entry point (component, test, script) measures the same metrics it renders.
 */

import type { Messages } from "@/lib/messages/zh";
import { Edge, Graph, Node } from "./netron/grapher.js";
import { layout as dagreLayout } from "./netron/dagre.js";
import { timeSpan } from "./perf";
import type { EdgeRoutes, LayoutMap, NodeBox, PerformanceMark, Point, RenderEdge, RenderNode } from "./types";

// Base Netron appearance first, then the diff/interaction layer. Imported here
// (not only in `NetronGraph.tsx`) because `getBBox()` metrics depend on the
// graph font/box rules: measuring without these stylesheets yields sizes that do
// not match what the renderer draws. Order is load-bearing — `styles.css`
// overrides `grapher.css`. Bundlers de-duplicate these side-effect imports.
import "./netron/grapher.css";
import "./styles.css";

const NS = "http://www.w3.org/2000/svg";

/** Netron renders top-to-bottom by default. */
const DEFAULT_DIRECTION = "vertical" as const;

/** Padding, in graph units, that `fit()` leaves around the graph's bbox. */
const DEFAULT_FIT_MARGIN = 40;

/**
 * Gap, in graph units, left between the focus target and the viewport edge.
 * Matches the padding `fit()` uses so the two modes look consistent.
 */
const FOCUS_MARGIN = 40;

/**
 * Zoom clamp, mirroring Netron's own `_updateZoom` bounds.
 *
 * This is the *interactive* range. The opening view has a different upper bound
 * (see `FOCUS_MAX_SCALE`) because a 1400-node graph fitted to a 1000px window
 * lands near scale 0.05, and letting the user wheel back out that far from a
 * readable view is how a graph becomes a grey smear they cannot recover from.
 *
 * The upper bound is much lower than it used to be (was 50). Zoom is now
 * implemented as a CSS pixel size on the scrollable canvas, so `MAX_ZOOM ×
 * canvas` is a real DOM length: at 50× a 40 000px-tall graph would ask for a
 * two-million-pixel-tall element. 4× is still four times the natural size, which
 * is as far in as anyone reads, and it keeps the canvas well inside every
 * engine's element-size limits.
 */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;

export function clampScale(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

/**
 * Largest CSS length, in pixels, the canvas is allowed to reach on either axis.
 *
 * A graph laid out by dagre is a single column of ranks, so `viewBox` height
 * grows with node count: 1400 nodes is already ~40 000 graph units. Zoom
 * multiplies that, and browsers start dropping paint above roughly 33 million
 * pixels per axis. This ceiling keeps the interactive zoom useful instead of
 * letting it produce a canvas the compositor quietly refuses to draw.
 */
const MAX_CANVAS_PX = 200_000;

/**
 * Margin, in graph units, baked around the content inside the canvas.
 *
 * This is what gives the graph somewhere to sit when it is scrolled to an edge,
 * and it is why `origin`'s transform is a constant: content coordinates map to
 * canvas coordinates as `+CANVAS_MARGIN`, so nothing has to move when the view
 * does. Netron uses 100 here too (`view.js` `restore()`).
 */
const CANVAS_MARGIN = 100;

/**
 * Largest scale the opening view will use.
 *
 * Netron caps its zoom at 1.4 and opens at 1, i.e. a graph is never blown up
 * beyond its natural size on load. We open at 1 whenever it fits, and only
 * shrink for graphs too wide to show at 1:1 — never grow, because a 3-node
 * graph blown up to fill a 1400px pane looks like a poster, not a diagram.
 */
const FOCUS_MAX_SCALE = 1;

/**
 * Spacing handed to dagre. Mirrors what grapher sets before delegating
 * (`grapher.js` assigns `nodesep = 20; ranksep = 20;`) so union layouts look
 * like single-graph layouts.
 */
const LAYOUT_SPACING = { nodesep: 20, ranksep: 20 };

let graphSeq = 0;

/** Per-graph DOM-id prefix. Keeps marker ids unique across graphs on one page. */
export function nextGraphPrefix(): string {
  return `ng${(++graphSeq).toString(36)}`;
}

// ---------------------------------------------------------------------------
// Spec → grapher model
// ---------------------------------------------------------------------------

const diffMarks = {
  added: "M-4 0H4 M0 -4V4",
  removed: "M-4 0H4",
  changed: "M-4 4L-3.5 1.5L2.5 -4.5L4.5 -2.5L-1.5 3.5Z",
};

/** Add the marks after layout so they never affect node sizes or edge routing. */
export function markDifferences(handle: GraphHandle, nodes: RenderNode[]): void {
  for (const { id, status } of nodes) {
    if (!status || status === "same") continue;
    const node = handle.nodeMap.get(id);
    if (!node?.element || !node.border) continue;
    const element = node.element;
    const doc = element.ownerDocument;
    const halo = node.border.cloneNode(false) as SVGPathElement;
    halo.setAttribute("class", "diff-halo");
    element.prepend(halo);

    const badge = doc.createElementNS(NS, "g");
    badge.setAttribute("class", "diff-badge");
    badge.setAttribute("transform", "translate(-3, -2)");
    const circle = doc.createElementNS(NS, "circle");
    circle.setAttribute("r", "8");
    const symbol = doc.createElementNS(NS, "path");
    symbol.setAttribute("d", diffMarks[status]);
    badge.append(circle, symbol);
    element.append(badge);
  }
}

function setDiffTooltip(element: Element, text: string): void {
  let title = Array.from(element.children).find((child) =>
    child.classList.contains("diff-tooltip"),
  );
  if (!title) {
    title = element.ownerDocument.createElementNS(NS, "title");
    title.setAttribute("class", "diff-tooltip");
    element.prepend(title);
  }
  title.textContent = text;
}

/** Update hover text without rebuilding the SVG or moving the viewport. */
export function localizeDiffTooltips(
  handle: GraphHandle,
  nodes: RenderNode[],
  diff: Messages["diff"],
): void {
  const weights = {
    added: diff.addedWeight,
    removed: diff.removedWeight,
    changed: diff.changedWeight,
  };
  for (const { id, status, label, chips, weightStatus } of nodes) {
    if ((!status || status === "same") && !weightStatus) continue;
    const element = handle.nodeMap.get(id)?.element;
    if (!element) continue;
    if (status && status !== "same") {
      setDiffTooltip(element, diff[status] + " · " + label);
    }
    if (!weightStatus || !chips) continue;
    for (const row of element.querySelectorAll("[data-weight-index]")) {
      const index = Number(row.getAttribute("data-weight-index"));
      const change = weightStatus[index];
      const chip = chips[index];
      if (change && change !== "same" && chip) {
        setDiffTooltip(row, weights[change] + " · " + chip[0]);
      }
    }
  }
}

/** Cost annotations are a DOM overlay, like diff badges: graph geometry stays fixed. */
export function markPerformance(
  handle: GraphHandle,
  marks?: ReadonlyMap<string, PerformanceMark>,
): void {
  for (const [id, node] of handle.nodeMap) {
    const element = node?.element as Element | undefined;
    if (!element || !node?.border) continue;
    for (const child of Array.from(element.children)) {
      if (child.classList.contains("perf-overlay")) child.remove();
    }
    const mark = marks?.get(id);
    if (!mark) continue;
    const doc = element.ownerDocument;
    const halo = node.border.cloneNode(false) as SVGPathElement;
    halo.setAttribute("class", "perf-overlay perf-halo");
    halo.style.strokeWidth = (2 + 10 * mark.intensity) + "px";
    halo.style.strokeOpacity = String(0.18 + 0.72 * mark.intensity);
    element.prepend(halo);
    const title = doc.createElementNS(NS, "title");
    title.setAttribute("class", "perf-overlay");
    title.textContent = mark.title;
    element.prepend(title);
    if (!mark.label) continue;
    const group = doc.createElementNS(NS, "g");
    group.setAttribute("class", "perf-overlay perf-mark");
    group.setAttribute("transform", "translate(" + (node.width - 6) + ", -8)");
    const pill = doc.createElementNS(NS, "rect");
    pill.setAttribute("x", "-58");
    pill.setAttribute("y", "-2");
    pill.setAttribute("width", "58");
    pill.setAttribute("height", "17");
    pill.setAttribute("rx", "5");
    const label = doc.createElementNS(NS, "text");
    label.textContent = mark.label;
    label.setAttribute("x", "-29");
    label.setAttribute("y", "9.5");
    group.append(pill, label);
    element.append(group);
  }
}

/**
 * Build a `grapher.Node` from a spec.
 *
 * `spec.status` is folded into `node.class` here, before `build()`, so
 * `Node.build()` emits `class="node diff-changed"` directly. `Node.update()`
 * re-writes `transform`/`d` only, so the class survives re-renders.
 */
export function createNode(
  spec: RenderNode,
  showAttributes = false,
): Node {
  const node = new Node();
  // `Graph` keys nodes by `node.name`; it must be the stable spec id.
  node.name = spec.id;

  const status = spec.status;
  if (status && status !== "same") {
    node.class = `diff-${status}`;
  }

  const header = node.header();
  const title = header.add(null, [
    "node-item-type",
    ...(spec.category ? [`node-item-type-${spec.category.toLowerCase()}`] : []),
  ]);
  // Without content the title renders as a single non-breaking space.
  title.content = spec.label;

  // Chip rows and argument rows share ONE list block (chips first), which is how
  // Netron draws weights/constants above the attributes. Still create no list at
  // all when both are empty.
  const chips = spec.chips ?? [];
  // Attribute rows are optional; chips belong to the list independently and stay visible.
  const args = showAttributes ? (spec.args ?? []) : [];
  if (chips.length > 0 || args.length > 0) {
    const list = node.list();
    for (const [index, [name, value]] of chips.entries()) {
      const item = list.argument(name, value);
      // Netron labels weights/constants with a bold name and NO equals sign;
      // only a scalar value keeps `name = value`. Shape text always starts with
      // `〈` (see `types.ts`). `grapher.js` bolds the name whenever the separator
      // is not `=`, so leaving the default `''` is what produces that look.
      if (!String(value).startsWith("〈")) {
        item.separator = " = ";
      }
      const status = spec.weightStatus?.[index];
      if (status && status !== "same") {
        const statusClass = `weight-${status}`;
        item.className = statusClass;
        const originalBuild = item.build.bind(item);
        item.build = function (doc: Document, parent: Element): void {
          // Reuse grapher's measured text/layout untouched; only add the status
          // once the row exists, so its width and node placement stay stable.
          originalBuild(doc, parent);
          item.element?.classList.add(statusClass);
          item.element?.setAttribute("data-weight-index", String(index));
        };
      }
      // `argument()` does not register the item; `add()` does.
      list.add(item);
    }
    for (const [name, value] of args) {
      const item = list.argument(name, value);
      item.separator = " = ";
      list.add(item);
    }
  }
  return node;
}

/**
 * Build a `Graph` plus its spec-id → `Node` map from plain render data.
 *
 * Pure model construction: no DOM, nothing measured. Call `createHandle()` +
 * `buildAndMeasure()` to render it.
 */
export function createGraph(
  specs: { nodes: RenderNode[]; edges: RenderEdge[] },
  opts?: { direction?: "vertical" | "horizontal"; showAttributes?: boolean },
): { graph: Graph; nodeMap: Map<string, Node> } {
  const graph = new Graph(false);
  // Must be set before layout() — see module header.
  graph.options = { direction: opts?.direction ?? DEFAULT_DIRECTION };

  const nodeMap = new Map<string, Node>();
  for (const spec of specs.nodes) {
    const node = createNode(spec, opts?.showAttributes);
    nodeMap.set(spec.id, node);
    graph.setNode(node);
  }

  for (const spec of specs.edges) {
    const from = nodeMap.get(spec.from);
    const to = nodeMap.get(spec.to);
    // `setEdge` throws on unknown endpoints; skip malformed edges instead.
    if (!from || !to) continue;
    const edge = new Edge(from, to);
    // Edge's constructor sets only `from`/`to`; the graph keys are v/w.
    edge.v = spec.from;
    edge.w = spec.to;
    if (spec.label) edge.label = spec.label;
    // Remembered here and applied as a classList add after build() — see
    // `applyDiffClasses()`.
    edge.status = spec.status;
    graph.setEdge(edge);
  }

  return { graph, nodeMap };
}

// ---------------------------------------------------------------------------
// Viewport serialisation
// ---------------------------------------------------------------------------

/**
 * Serialise layout work per host element.
 *
 * Measuring costs one forced layout per `<text>` (`getBBox`); two graphs
 * measured concurrently interleave those forced reflows and thrash. A plain
 * promise chain keyed by host is enough because renders for one host are already
 * ordered by React's effect lifecycle.
 */
const hostQueues = new WeakMap<Element, Promise<void>>();

function enqueue<T>(host: Element, task: () => Promise<T>): Promise<T> {
  const previous = hostQueues.get(host) ?? Promise.resolve();
  const result = previous.then(task, task);
  // Keep the chain alive even when `task` rejects.
  hostQueues.set(
    host,
    result.then(
      () => undefined,
      () => undefined,
    ),
  );
  return result;
}

/**
 * Wait until the document is laid out well enough to measure text.
 *
 * `getBBox()` needs the element rendered: fonts settled plus a couple of
 * animation frames so the fresh `<svg>` has actually been painted. Netron itself
 * waits for `document.fonts.ready` and three frames (`view.js`); two frames after
 * fonts are ready is equivalent for our purposes.
 */
async function waitForPaint(): Promise<void> {
  if (document.fonts && typeof document.fonts.ready?.then === "function") {
    try {
      await document.fonts.ready;
    } catch {
      // Font loading failures must not break rendering.
    }
  }
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Rename the three `#arrowhead*` markers to `<prefix>-…` and re-point the
 * `marker-end` rules at the renamed ones.
 *
 * SVG `url(#id)` resolves against the whole document, so without this two graphs
 * on one page share whichever `#arrowhead` came first. The override is delivered
 * through a scoped CSS rule (not an inline `style` attribute) because
 * `Edge.select()` / `deselect()` replace the `<path>` with `cloneNode(true)`,
 * which drops CSSOM-only changes but keeps `class` — and keeps matching a
 * class-based selector.
 */
function isolateMarkers(svg: SVGSVGElement, origin: SVGGElement, prefix: string): void {
  svg.setAttribute("data-graph", prefix);
  for (const id of ["arrowhead", "arrowhead-select", "arrowhead-hover"]) {
    const marker = origin.querySelector<SVGElement>(`#${id}`);
    if (marker) marker.id = `${prefix}-${id}`;
  }
  const style = document.createElementNS(NS, "style");
  style.textContent = [
    `[data-graph="${prefix}"] .edge-path { marker-end: url(#${prefix}-arrowhead); }`,
    `[data-graph="${prefix}"] .select.edge-path { marker-end: url(#${prefix}-arrowhead-select); }`,
    `[data-graph="${prefix}"] .edge-path:hover { marker-end: url(#${prefix}-arrowhead-hover); }`,
  ].join("\n");
  svg.appendChild(style);
}

/**
 * Apply the per-edge diff classes after `build()`.
 *
 * `Edge.build()` copies `this.class` into the element's `class` attribute, but
 * the class is also added via `classList` so that it is guaranteed to be present
 * even if the element is replaced later (`Edge.select()` clones the path and
 * copies `class`, so it survives).
 */
function applyDiffClasses(graph: Graph): void {
  for (const entry of graph.edges.values()) {
    const edge = entry.label;
    const status = edge?.status;
    if (!status || status === "same") continue;
    const element = edge.element as Element | undefined;
    if (element) element.classList.add(`diff-${status}`);
  }
}

// ---------------------------------------------------------------------------
// Graph handle
// ---------------------------------------------------------------------------

/**
 * A live graph: the grapher objects, the DOM it draws into, plus the few
 * viewport operations Netron's own `view.js` normally provides.
 *
 * The viewport is a scroll offset plus a CSS size (see `createHandle`), so every
 * method here changes one style width/height or one scroll position. None of them
 * rewrite geometry inside the graph, which is what keeps a 1400-node model
 * interactive: the previous transform-based viewport re-laid-out the whole SVG
 * subtree on every wheel tick and drag frame.
 */
export interface ViewportSnapshot {
  /** Full laid-out graph bounds, without the canvas breathing room. */
  content: NodeBox;
  /** The portion of `content` currently visible in the scroll container. */
  visible: NodeBox;
  scale: number;
}

export interface GraphHandle {
  graph: Graph;
  nodeMap: Map<string, Node>;
  /** The scroll container — the same element the caller passed to `createHandle`. */
  host: HTMLElement;
  /** The sized content box wrapping the `<svg>`; carries the zoom as a CSS size. */
  canvas: HTMLDivElement;
  svg: SVGSVGElement;
  origin: SVGGElement;
  /** Remove the built DOM from its host and drop references. Idempotent. */
  destroy(): void;
  /** Add `cls` to the nodes whose spec id is in `ids`; remove it from the rest. */
  setHighlight(ids: Set<string>, cls: string): void;
  /**
   * Give the canvas its final size and place the opening view.
   *
   * Must run once the graph is laid out — before that the content box is unknown.
   * `focus` is the graph-space box to reveal (default: the graph's front rank, i.e.
   * where the model starts); `focusScale` the zoom to draw it at (`null` fits the
   * focus box, capped at 1:1). This is the call that writes the canvas dimensions
   * and the scroll position; every other method adjusts them afterwards.
   */
  prepare(
    focus?: NodeBox | null,
    focusScale?: number | null,
    /** Graph-space box the canvas must cover; defaults to this graph's own bbox. */
    content?: NodeBox | null,
  ): void;
  /** Fit the whole graph into the viewport, with `margin` graph units of padding. */
  fit(margin?: number, sharedBox?: NodeBox): void;
  /** Copy a peer's absolute viewport without remeasuring or changing the origin. */
  followViewport(source: GraphHandle): void;
  focusPoint(point: Point): void;
  /** Centre the viewport on a graph point without changing the current zoom. */
  panTo(point: Point): void;
  /**
   * Fit an explicit graph-space box instead of the graph's own bbox.
   *
   * This is what makes a shared-layout diff view line up: both panes are handed
   * the *union* box, so they get the same scale and the same centre even though
   * one side has `removed` nodes and the other has `added` ones. Without it, each
   * pane fits its own bbox and the two silently drift apart at any zoom.
   */
  fitToBox(box: NodeBox, margin?: number): void;
  /** Multiply the current zoom by `factor` (clamped), keeping the centre fixed. */
  zoomBy(factor: number): void;
  /**
   * Multiply the current zoom by `factor` (clamped), keeping the *viewpoint*
   * `(x, y)` fixed instead of the centre.
   *
   * `x`/`y` are in viewport (CSS pixel) coordinates relative to the host's
   * top-left corner, which is exactly what `event.offsetX/offsetY` or
   * `clientX - rect.left` gives. Wheel zoom must anchor on the pointer: zooming
   * about the centre makes the content the user is pointing at drift away.
   */
  zoomAt(factor: number, x: number, y: number): void;
  /** Scroll by `(dx, dy)` viewport pixels. Panning, in one call. */
  panBy(dx: number, dy: number): void;
  /** Current zoom factor (0.05 … 4). */
  getScale(): number;
  /** Read the geometry used by overview controls such as the minimap. */
  getViewportSnapshot(): ViewportSnapshot | null;
  /** Subscribe to coalesced scroll, pan and zoom changes. */
  subscribeViewport(listener: () => void): () => void;
  /** Open at the top on this node and a readable scale; other nodes stay reachable. */
  setOpeningBox(box: NodeBox): void;
  /** Restore the opening view (or the last explicit fit). */
  resetZoom(): void;
}

/**
 * Create the `<svg>` skeleton inside `host` and a handle wrapping it.
 *
 * Only creates DOM; nothing is built or measured until `buildAndMeasure()`.
 * One handle owns exactly one `<svg>`: never re-use a handle across builds
 * (`graph.build()` appends and never clears).
 */
export function createHandle(
  graph: Graph,
  nodeMap: Map<string, Node>,
  host: HTMLElement,
  onScale?: (scale: number) => void,
): GraphHandle {
  const doc = host.ownerDocument;

  // Viewport model: the host is a SCROLL CONTAINER and the zoom is a CSS size.
  //
  // This is Netron's own approach (`view.js` `_updateZoom` / `index.html`'s
  // `.target`/`.canvas` rules) and it is the whole reason large graphs became
  // smooth: panning and zooming only touch `scrollLeft`/`scrollTop` or a style
  // width/height, so the browser can composite the already-painted graph instead
  // of re-running layout for every node.
  //
  // The previous design scaled a single `<g>` via `transform` on the SVG root.
  // That changes geometry for the entire subtree, which invalidates all ~1700
  // node and ~1900 edge boxes on *every* frame — measured at 18 FPS on a
  // 1400-node model, and no CSS hint (`will-change`, `contain`, hidden edge
  // layer) helped, because the cost is the re-layout itself, not painting.
  //
  // So: `host` scrolls, `canvas` is the sized content box, and `origin` keeps a
  // CONSTANT translate that only shifts content into the canvas's margin. Never
  // write the viewport into `origin`'s transform again.
  const canvas = doc.createElement("div") as HTMLDivElement;
  canvas.className = "netron-canvas";
  // Until `prepare()` knows the laid-out content box, the canvas simply fills the
  // pane: the graph is built and measured at 1:1 inside it, exactly as Netron
  // does before `restore()` (`view.js` gives `.canvas` width/height 100%).
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  host.appendChild(canvas);

  const svg = doc.createElementNS(NS, "svg") as SVGSVGElement;
  // Natural size until `prepare()` knows the content box; that keeps text
  // measurement (which needs a laid-out, painted subtree) at 1:1.
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("preserveAspectRatio", "none");
  canvas.appendChild(svg);

  const origin = doc.createElementNS(NS, "g") as SVGGElement;
  svg.appendChild(origin);

  /**
   * Current zoom. `scale = 1` means one graph unit = one CSS pixel — exactly
   * Netron's `_zoom`, and exactly what `restore()` opens a model at.
   *
   * Kept as state rather than read back from the DOM because reading
   * `offsetWidth` forces a synchronous layout: the very thing this design exists
   * to avoid.
   */
  let scale = 1;
  /** Natural content size in graph units, margins included. `0` until `prepare()`. */
  let contentWidth = 0;
  let contentHeight = 0;
  /**
   * Graph-space origin of the canvas content: the `x`/`y` of the bbox
   * `measureCanvas()` last baked into `origin`'s translate.
   *
   * Needed because dagre layouts do not start at (0, 0) — they are centred on it.
   * Mapping a graph point to a canvas pixel is therefore
   * `(graph - contentOrigin + CANVAS_MARGIN) * scale`, and forgetting the
   * `contentOrigin` term silently misplaces every scroll position by however far
   * the layout sits from the origin.
   */
  let contentX = 0;
  let contentY = 0;
  let measuredContent: NodeBox | null = null;
  let destroyed = false;
  const viewportListeners = new Set<() => void>();
  let viewportFrame = 0;
  const scheduleViewportChange = (): void => {
    if (viewportFrame || destroyed) return;
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = 0;
      for (const listener of viewportListeners) listener();
    });
  };
  host.addEventListener("scroll", scheduleViewportChange, { passive: true });
  /** The view `resetZoom()` restores; `null` before `prepare()`. */
  let initialView: { scale: number; scrollLeft: number; scrollTop: number } | null = null;
  /** Focus box for a readable opening view. Does not alter graph coordinates. */
  let openingBox: NodeBox | null = null;

  /** Canvas CSS size for the current zoom, with the element-length ceiling applied. */
  const canvasSize = (): { width: number; height: number } => {
    const width = Math.min(MAX_CANVAS_PX, Math.max(1, contentWidth * scale));
    const height = Math.min(MAX_CANVAS_PX, Math.max(1, contentHeight * scale));
    return { width, height };
  };

  /** Apply `scale` to the canvas and to the `<svg>`'s viewBox mapping. */
  const applyScale = (): void => {
    const size = canvasSize();
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
    onScale?.(scale);
    scheduleViewportChange();
  };

  /**
   * Establish the content box: constant origin shift, natural size, viewBox.
   *
   * This is the only place `origin`'s `transform` is ever written, and it holds a
   * pure translation with `scale(1)` — Netron's `restore()` does the same. All
   * zooming happens on the `<svg>`'s `viewBox`, i.e. as a mapping of the painted
   * vector content onto a CSS box, which the compositor can handle without
   * invalidating the geometry of ~1700 individual node elements.
   */
  const measureCanvas = (box: NodeBox): void => {
    measuredContent = { ...box };
    contentX = box.x;
    contentY = box.y;
    origin.setAttribute(
      "transform",
      `translate(${CANVAS_MARGIN - box.x},${CANVAS_MARGIN - box.y})`,
    );
    contentWidth = Math.max(1, Math.ceil(box.width + CANVAS_MARGIN * 2));
    contentHeight = Math.max(1, Math.ceil(box.height + CANVAS_MARGIN * 2));
    // The SVG spans the full natural content box; its CSS box (the parent
    // `netron-canvas` div) is what carries the zoom.
    svg.setAttribute("viewBox", `0 0 ${contentWidth} ${contentHeight}`);
  };

  /** Content pixel offset of a graph point, given the baked origin translate. */
  const toContentX = (graphX: number): number =>
    (graphX - contentX + CANVAS_MARGIN) * scale;
  const toContentY = (graphY: number): number =>
    (graphY - contentY + CANVAS_MARGIN) * scale;

  /**
   * Zoom to `next` and keep the content under `(anchorX, anchorY)` stationary.
   *
   * `anchorX`/`anchorY` are viewport pixels relative to the host's visible box.
   * The content point under the anchor is recovered from the scroll offset, then
   * scrolled back into place after the canvas resizes — the same compensation
   * Netron does in `_updateZoom`. Without it the graph drifts to the top-left
   * corner on every wheel notch.
   */
  const applyZoom = (next: number, anchorX: number, anchorY: number): void => {
    const target = clampScale(next);
    if (target === scale) return;

    // Inverse of `toContentX`/`toContentY`.
    const graphX = (host.scrollLeft + anchorX) / scale + contentX - CANVAS_MARGIN;
    const graphY = (host.scrollTop + anchorY) / scale + contentY - CANVAS_MARGIN;

    scale = target;
    applyScale();

    // Assigning the offsets lets the browser clamp them to the new scroll range.
    host.scrollLeft = Math.max(0, toContentX(graphX) - anchorX);
    host.scrollTop = Math.max(0, toContentY(graphY) - anchorY);
  };

  /** Zoom that makes `box` fit the viewport with `margin` CSS px on each side. */
  const fitScaleFor = (
    box: { width: number; height: number },
    margin: number = DEFAULT_FIT_MARGIN,
  ): number => {
    const width = host.clientWidth - margin * 2;
    const height = host.clientHeight - margin * 2;
    if (width <= 0 || height <= 0 || box.width <= 0 || box.height <= 0) return 1;
    return clampScale(Math.min(width / box.width, height / box.height));
  };

  /** Remember the view `resetZoom()` returns to. */
  const rememberView = (): void => {
    initialView = { scale, scrollLeft: host.scrollLeft, scrollTop: host.scrollTop };
  };

  /** Bounding box of the drawn content in graph coordinates, or `null` if empty. */
  const contentBox = (): NodeBox | null => {
    const box = origin.getBBox();
    if (!box || (box.width === 0 && box.height === 0)) return null;
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  };

  /**
   * Reveal `box` at `next`, keeping the scroll offset clamped.
   *
   * `align: "top"` puts the box's top edge near the pane's top — the graph flows
   * downward, so centring vertically would waste half the pane on empty space
   * above the first row and hide what comes next.
   */
  const revealBox = (
    box: NodeBox,
    next: number,
    align: "centre" | "top",
  ): void => {
    scale = clampScale(next);
    applyScale();
    const cx = toContentX(box.x + box.width / 2);
    host.scrollLeft = Math.max(0, cx - host.clientWidth / 2);
    const top = align === "centre"
      ? toContentY(box.y + box.height / 2) - host.clientHeight / 2
      : toContentY(box.y) - FOCUS_MARGIN;
    host.scrollTop = Math.max(0, top);
  };

  const handle: GraphHandle = {
    graph,
    nodeMap,
    host,
    canvas,
    svg,
    origin,

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(viewportFrame);
      viewportFrame = 0;
      viewportListeners.clear();
      host.removeEventListener("scroll", scheduleViewportChange);
      // grapher registers no global listeners (verified upstream), so dropping
      // the subtree is complete teardown.
      host.replaceChildren();
    },

    setHighlight(ids: Set<string>, cls: string): void {
      for (const [id, node] of nodeMap) {
        const element = node.element as Element | undefined;
        if (!element) continue;
        if (ids.has(id)) element.classList.add(cls);
        else element.classList.remove(cls);
      }
    },

    prepare(focus = null, focusScale = null, content = null): void {
      // `content` is the graph-space box the canvas must cover. A diff pane passes
      // the *union* box: its own bbox is smaller than the union (it lacks the
      // other side's nodes), and a smaller canvas means a different scroll offset
      // for the same focus box — the two panes would open a few hundred pixels
      // apart. Sharing the content box makes the scroll offsets identical.
      const measured = content ?? contentBox();
      if (!measured) {
        // Nothing drawn: size the canvas to a stamp so the host does not collapse.
        contentWidth = 1;
        contentHeight = 1;
        scale = 1;
        applyScale();
        initialView = { scale, scrollLeft: 0, scrollTop: 0 };
        return;
      }
      // The canvas must cover the WHOLE graph, not just the focus box, or the user
      // could never scroll past the first screenful.
      measureCanvas(measured);

      // An explicit opening box wins over a caller's whole-rank focus: diff
      // branches can make that band enormous even though the first operation is
      // a normal-sized node. Single views still use Netron's front rank.
      const target = openingBox ?? focus ?? firstRank([...nodeMap.values()]);
      if (!target) {
        // Laid out but with no coordinates at all: a fit is all we can promise.
        // Still capped at 1:1, for the same reason as below — a tiny graph (or a
        // test stub) must not open magnified past its natural size.
        revealBox(
          measured,
          Math.min(FOCUS_MAX_SCALE, fitScaleFor(measured, DEFAULT_FIT_MARGIN)),
          "centre",
        );
        rememberView();
        return;
      }
      // Never magnify the opening view past 1:1 — text at 4x is worse than text at
      // 1x, and the reader's next move is to scroll down anyway. Netron opens at
      // 100% for the same reason (`restore()` calls `_updateZoom(1)`).
      const next = Math.min(
        FOCUS_MAX_SCALE,
        focusScale ?? fitScaleFor(target, DEFAULT_FIT_MARGIN),
      );
      revealBox(target, next, "top");
      rememberView();
    },

    setOpeningBox(box): void {
      openingBox = box;
    },

    focusPoint(point): void {
      // Restore readability after a whole-model fit without replacing the reset view.
      revealBox({ ...point, width: 0, height: 0 }, Math.max(scale, 1), "centre");
    },

    panTo(point): void {
      host.scrollLeft = Math.max(0, toContentX(point.x) - host.clientWidth / 2);
      host.scrollTop = Math.max(0, toContentY(point.y) - host.clientHeight / 2);
      scheduleViewportChange();
    },

    followViewport(source): void {
      const next = source.getScale();
      if (scale !== next) {
        scale = next;
        applyScale();
      }
      const { scrollLeft, scrollTop } = source.host;
      if (host.scrollLeft !== scrollLeft) host.scrollLeft = scrollLeft;
      if (host.scrollTop !== scrollTop) host.scrollTop = scrollTop;
      scheduleViewportChange();
    },

    fit(margin: number = DEFAULT_FIT_MARGIN, sharedBox): void {
      const box = sharedBox ?? contentBox();
      if (!box) {
        revealBox({ x: 0, y: 0, width: 1, height: 1 }, 1, "centre");
        rememberView();
        return;
      }
      // Only the content box can change between calls (a rebuild), so re-measure:
      // `fit()` doubles as "re-fit after the graph changed".
      measureCanvas(box);
      revealBox(box, fitScaleFor(box, margin), "centre");
      rememberView();
    },

    fitToBox(box, margin: number = DEFAULT_FIT_MARGIN): void {
      const content = contentBox();
      if (content) measureCanvas(content);
      revealBox(box, fitScaleFor(box, margin), "centre");
      rememberView();
    },

    zoomBy(factor: number): void {
      // Centre-anchored zoom is the toolbar's behaviour: the pane's centre is the
      // only sensible anchor when the user is not pointing at the graph.
      handle.zoomAt(factor, host.clientWidth / 2, host.clientHeight / 2);
    },

    zoomAt(factor: number, x: number, y: number): void {
      if (!Number.isFinite(factor) || factor <= 0) return;
      applyZoom(scale * factor, x, y);
    },

    panBy(dx: number, dy: number): void {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      if (dx === 0 && dy === 0) return;
      host.scrollLeft -= dx;
      host.scrollTop -= dy;
    },

    getScale(): number {
      return scale;
    },

    getViewportSnapshot(): ViewportSnapshot | null {
      if (!measuredContent) return null;
      const content = { ...measuredContent };
      const canvas = canvasSize();
      const visibleAxis = (
        start: number,
        length: number,
        scroll: number,
        viewportPixels: number,
        canvasPixels: number,
      ): [number, number] => {
        if (viewportPixels >= canvasPixels) return [start, length];
        const rawStart = scroll / scale + start - CANVAS_MARGIN;
        const rawEnd = rawStart + viewportPixels / scale;
        const clippedStart = Math.max(start, rawStart);
        const clippedEnd = Math.min(start + length, rawEnd);
        return [clippedStart, Math.max(0, clippedEnd - clippedStart)];
      };
      const [x, width] = visibleAxis(
        content.x,
        content.width,
        host.scrollLeft,
        host.clientWidth,
        canvas.width,
      );
      const [y, height] = visibleAxis(
        content.y,
        content.height,
        host.scrollTop,
        host.clientHeight,
        canvas.height,
      );
      return { content, visible: { x, y, width, height }, scale };
    },

    subscribeViewport(listener): () => void {
      viewportListeners.add(listener);
      return () => viewportListeners.delete(listener);
    },

    resetZoom(): void {
      if (initialView) {
        scale = initialView.scale;
        applyScale();
        host.scrollLeft = initialView.scrollLeft;
        host.scrollTop = initialView.scrollTop;
        return;
      }
      handle.fit();
    },
  };

  return handle;
}

// ---------------------------------------------------------------------------
// Build + measure
// ---------------------------------------------------------------------------

/**
 * Build the graph's DOM into the handle's `<svg>` and measure every node.
 *
 * The host element must be visible while this runs (see the module header):
 * a detached or `display:none` host makes every `getBBox()` return 14x8 and the
 * layout collapses silently.
 *
 * Also runs the marker-isolation pass and applies edge diff classes. Does NOT
 * lay out: the caller runs `graph.layout()` (or `applyPresetLayout()`) and then
 * `graph.update()`.
 */
export async function buildAndMeasure(
  handle: GraphHandle,
  host: HTMLElement,
  prefix: string,
): Promise<void> {
  await enqueue(host, async () => {
    const { graph, svg, origin } = handle;
    // Phase timings: a 1400-node model spends its seconds in different places
    // than a 3-node one, and only measurement tells us which. See `perf.ts`.
    await timeSpan(
      "build",
      () => {
        graph.build(host.ownerDocument, origin);
        // Keep the view id on the rendered DOM. Event handling must not depend
        // on grapher instances or a side table surviving later updates.
        for (const [id, node] of handle.nodeMap) {
          (node.element as Element | undefined)?.setAttribute("data-node-id", id);
        }
        isolateMarkers(svg, origin, prefix);
      },
      () => ({ nodes: handle.graph.nodes.size, edges: handle.graph.edges.size }),
    );
    // Wait for fonts + paint before touching getBBox().
    await timeSpan("fonts", waitForPaint);
    await timeSpan(
      "measure",
      () => graph.measure(),
      () => ({ nodes: handle.graph.nodes.size }),
    );
    applyDiffClasses(graph);
  });
}

// ---------------------------------------------------------------------------
// Shared layout
// ---------------------------------------------------------------------------

/** Unambiguous key for a directed edge. Its endpoints form one logical route. */
export const edgeRouteKey = (from: string, to: string): string => JSON.stringify([from, to]);

/** The geometry shared by both diff panes, computed in a single dagre pass. */
export interface UnionLayout {
  coords: LayoutMap;
  routes: EdgeRoutes;
}

/**
 * Lay out two node sets as ONE union graph so both renders share coordinates.
 *
 * The union is keyed by `RenderNode.id`: a node present on both sides collapses
 * into one union node whose size is the component-wise max of the two sides, so
 * neither side's box is clipped and both renders agree on every centre. Edges are
 * unioned by `from>to`.
 *
 * The union graph is laid out with dagre directly — deliberately NOT through
 * `grapher.Graph.layout()`, which owns live `Node` objects, writes `node.x/y`
 * into them, and would tie the result to whichever graph happened to run first.
 * Save dagre's edge waypoints as well as the node centres: without the
 * waypoints, the renderer has to invent straight routes between the nodes.
 */
export function layoutUnion(
  leftNodes: RenderNode[],
  rightNodes: RenderNode[],
  leftEdges: RenderEdge[],
  rightEdges: RenderEdge[],
  sizes: Record<string, { width: number; height: number }>,
): UnionLayout {
  // `dagre.layout()` mutates these in place, adding centre coordinates x/y.
  type DagreNode = { v: string; width: number; height: number; x: number; y: number };
  const unionNodes = new Map<string, DagreNode>();

  // measureNodeSizes has already merged both sides using the larger dimensions.
  for (const { id } of [...leftNodes, ...rightNodes]) {
    if (unionNodes.has(id)) continue;
    const { width = 0, height = 0 } = sizes[id] ?? {};
    unionNodes.set(id, { v: id, width, height, x: 0, y: 0 });
  }

  type DagreEdge = { v: string; w: string; points?: Point[] };
  // A shared directed edge has one route. Its diff status stays with each
  // side's own render edge.
  const unionEdges = new Map<string, DagreEdge>();
  for (const edge of [...leftEdges, ...rightEdges]) {
    // Drop edges touching unknown nodes: dagre would create phantom ranks.
    if (!unionNodes.has(edge.from) || !unionNodes.has(edge.to)) continue;
    const key = edgeRouteKey(edge.from, edge.to);
    if (!unionEdges.has(key)) {
      unionEdges.set(key, { v: edge.from, w: edge.to });
    }
  }

  const nodes = [...unionNodes.values()];
  if (nodes.length === 0) return { coords: {}, routes: {} };
  const edges = [...unionEdges.values()];

  dagreLayout(nodes, edges, LAYOUT_SPACING, {});

  const result: LayoutMap = {};
  const routes: EdgeRoutes = {};
  for (const node of nodes) {
    result[node.v] = { x: node.x, y: node.y };
  }
  for (const edge of edges) {
    // Without endpoints grapher's renderer cannot draw the route. Leave such
    // an edge out of routes so applyPresetLayout can use its fallback.
    if (edge.points && edge.points.length >= 3) {
      routes[edgeRouteKey(edge.v, edge.w)] = edge.points.map(({ x, y }) => ({ x, y }));
    }
  }
  return { coords: result, routes };
}

/**
 * Bounding box covering every node box and routed edge, in graph coordinates.
 *
 * `coords` holds node centres and `sizes` holds extents, so each rect is
 * `centre ± size/2`. Nodes without a measured size contribute nothing — they
 * were never rendered, and inventing a size would silently skew the shared
 * scale of a two-pane diff.
 *
 * Returns a zero box at the origin when nothing is measurable, so callers can
 * pass the result straight to `fitToBox()` without special-casing empty graphs.
 */
export function unionBox(
  coords: LayoutMap,
  sizes: Record<string, { width: number; height: number }>,
  routes?: EdgeRoutes,
): NodeBox {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [id, point] of Object.entries(coords)) {
    const size = sizes[id];
    if (!size) continue;
    minX = Math.min(minX, point.x - size.width / 2);
    minY = Math.min(minY, point.y - size.height / 2);
    maxX = Math.max(maxX, point.x + size.width / 2);
    maxY = Math.max(maxY, point.y + size.height / 2);
  }

  // A long edge can wrap around neighbouring nodes even when both endpoints
  // sit near the centre. Include that bend in the canvas so it is not clipped
  // or impossible to scroll into view. Bezier controls are weighted averages
  // of this polyline, so they remain inside the same box.
  for (const points of Object.values(routes ?? {})) {
    for (const point of points) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }

  if (!Number.isFinite(minX)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Box covering the front rank of a laid-out graph, from explicit coordinates.
 *
 * The diff view cannot use `GraphHandle.focusTop()`: each pane holds only its own
 * side's nodes, so "the front rank of this pane" differs between panes and the two
 * transforms would drift — the exact failure `useSharedLayout()` exists to avoid.
 * This computes the front rank of the *union* layout instead, which both panes can
 * be handed as one `openView()` box.
 *
 * The front rank is the set of nodes sharing the smallest `y` (dagre puts a whole
 * rank on one centre line). Returns `null` when nothing is measurable.
 */
export function frontRankBox(
  coords: LayoutMap,
  sizes: Record<string, { width: number; height: number }>,
): NodeBox | null {
  const measured: NodeBox[] = [];
  for (const [id, centre] of Object.entries(coords)) {
    if (sizes[id]) measured.push({ ...centre, ...sizes[id] });
  }
  return firstRank(measured);
}

/** Dagre positions each node by its centre. Ignore unplaced nodes and allow subpixel noise. */
function firstRank(nodes: NodeBox[]): NodeBox | null {
  let minY = Infinity;
  for (const node of nodes) {
    if (Number.isFinite(node.x) && Number.isFinite(node.y)) minY = Math.min(minY, node.y);
  }
  if (!Number.isFinite(minY)) return null;

  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y, width = 0, height = 0 } of nodes) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || y - minY > 0.5) continue;
    left = Math.min(left, x - width / 2);
    top = Math.min(top, y - height / 2);
    right = Math.max(right, x + width / 2);
    bottom = Math.max(bottom, y + height / 2);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Route one edge between two already-positioned nodes.
 *
 * Fallback for a preset layout with no dagre route for an edge.
 * `Edge.update()` only uses the *middle* points of `edge.points` and derives the
 * two border intersections itself (`intersectRect`), so a 3-point polyline with
 * the midpoint in the middle renders exactly like a dagre-routed edge. This is
 * what makes preset/copied coordinates work without re-running dagre.
 */
function routeEdgeFallback(edge: Edge): void {
  const from = edge.from;
  const to = edge.to;
  const fx = from.x ?? 0;
  const fy = from.y ?? 0;
  const tx = to.x ?? 0;
  const ty = to.y ?? 0;
  const mid: Point = { x: (fx + tx) / 2, y: (fy + ty) / 2 };

  const vertical = Math.abs(ty - fy) >= Math.abs(tx - fx);
  let start: Point;
  let end: Point;
  if (vertical) {
    const down = ty >= fy;
    start = { x: fx, y: fy + (down ? 1 : -1) * (from.height ?? 0) / 2 };
    end = { x: tx, y: ty - (down ? 1 : -1) * (to.height ?? 0) / 2 };
  } else {
    const right = tx >= fx;
    start = { x: fx + (right ? 1 : -1) * (from.width ?? 0) / 2, y: fy };
    end = { x: tx - (right ? 1 : -1) * (to.width ?? 0) / 2, y: ty };
  }

  edge.points = [start, mid, end];
  // Edge label position (only rendered when `edge.label` is set).
  edge.x = mid.x;
  edge.y = mid.y;
}

/**
 * Position a built and measured graph from copied coordinates.
 *
 * Used for the "shared layout" diff view: dagre runs once over the union graph
 * (`layoutUnion()`), both sides then apply the same `LayoutMap`. Every node gets
 * `x/y`; nodes missing from `coords` fall back to `(0, 0)` so the caller sees a
 * degenerate but non-crashing layout (pass a complete map, e.g. the exact
 * `layoutUnion()` result).
 *
 * When `routes` is supplied (the union layout produced by `layoutUnion()`), an
 * edge on this side keeps dagre's complete route from that pass. Netron's own
 * `Edge.update()` clips the ends to the node borders and draws the curve. An
 * edge absent from the routes keeps the midpoint fallback.
 *
 * Must be called after `buildAndMeasure()` and before `graph.update()`.
 */
export async function applyPresetLayout(
  handle: GraphHandle,
  coords: LayoutMap,
  routes?: EdgeRoutes,
): Promise<void> {
  const { graph, nodeMap } = handle;

  for (const [id, node] of nodeMap) {
    const point = coords[id];
    node.x = point ? point.x : 0;
    node.y = point ? point.y : 0;
    // Node.layout() pushes x/y/width down into the child blocks (title bar,
    // argument rows). `Graph.layout()` normally does this for us.
    // eslint-disable-next-line no-await-in-loop
    await node.layout();
  }

  for (const entry of graph.edges.values()) {
    const edge = entry.label;
    const points = routes?.[edgeRouteKey(entry.v, entry.w)];
    if (points && points.length >= 3) {
      // Copy: both panes may use the same route, so keep their point arrays separate.
      edge.points = points.map(({ x, y }) => ({ x, y }));
      edge.x = (points[0].x + points[points.length - 1].x) / 2;
      edge.y = (points[0].y + points[points.length - 1].y) / 2;
    } else {
      routeEdgeFallback(edge);
    }
  }
}

// ---------------------------------------------------------------------------
// Headless measurement
// ---------------------------------------------------------------------------

/**
 * Measure every node's rendered size without keeping the DOM around.
 *
 * Uses a throwaway host that is attached to the document but parked off-screen
 * (`position:absolute; left:-99999px`) — `display:none` and detached nodes make
 * `getBBox()` return a bogus 14x8 that silently corrupts the layout. The host is
 * removed afterwards.
 *
 * Duplicate ids across `specs.nodes` (the left/right sides of a diff) are
 * measured separately and reduced with `Math.max`, so callers can pass
 * `[...leftNodes, ...rightNodes]` directly to get union sizes.
 *
 * Keyed by `RenderNode.id`; the result is what `layoutUnion()` expects.
 */
export async function measureNodeSizes(specs: {
  nodes: RenderNode[];
  edges: RenderEdge[];
  showAttributes?: boolean;
}): Promise<Record<string, { width: number; height: number }>> {
  const result: Record<string, { width: number; height: number }> = {};
  const list = specs.nodes;
  if (list.length === 0) return result;

  const doc = document;
  const host = doc.createElement("div");
  // Rendered but out of the way: getBBox() needs layout, not visibility.
  host.setAttribute("aria-hidden", "true");
  host.style.position = "absolute";
  host.style.left = "-99999px";
  host.style.top = "0";
  host.style.width = "4000px";
  host.style.height = "4000px";
  host.style.overflow = "hidden";
  host.style.pointerEvents = "none";
  doc.body.appendChild(host);

  // Unique internal ids: the same spec id may appear on both diff sides with
  // different labels/sizes, and `Graph` keys nodes by name.
  const internalIds = list.map((_, index) => `m${index}`);
  const nodes: RenderNode[] = list.map((spec, index) => ({ ...spec, id: internalIds[index] }));

  const { graph, nodeMap } = createGraph(
    { nodes, edges: [] },
    { showAttributes: specs.showAttributes },
  );
  const handle = createHandle(graph, nodeMap, host);
  try {
    await buildAndMeasure(handle, host, nextGraphPrefix());
    list.forEach((spec, index) => {
      const node = nodeMap.get(internalIds[index]);
      const width = node?.width ?? 0;
      const height = node?.height ?? 0;
      const previous = result[spec.id];
      if (previous) {
        previous.width = Math.max(previous.width, width);
        previous.height = Math.max(previous.height, height);
      } else {
        result[spec.id] = { width, height };
      }
    });
  } finally {
    handle.destroy();
    host.remove();
  }
  return result;
}
