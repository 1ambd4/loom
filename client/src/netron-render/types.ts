/**
 * Public data types for the vendored Netron renderer.
 *
 * These are deliberately plain (JSON-serialisable) so a Rust command / diff
 * engine can produce them directly: no DOM, no class instances.
 */

/** How an element differs between the two model versions being compared. */
export type DiffStatus = "same" | "changed" | "added" | "removed";

export interface PerformanceMark {
  label?: string;
  title: string;
  intensity: number;
}

/** One node to draw with the vendored Netron grapher kernel. */
export interface RenderNode {
  /** Stable identifier. Also the key used by `LayoutMap` and by edge endpoints. */
  id: string;
  /** Text drawn in the node's header bar. */
  label: string;
  /**
   * Netron colour category. Becomes the `node-item-type-<category>` class:
   * 'layer' | 'activation' | 'pool' | 'shape' | 'tensor' | 'transform' | 'data'
   * | 'normalization' | 'dropout' | 'quantization' | 'attention' | 'constant'
   * (any other string simply has no colour rule and renders neutral).
   */
  category?: string;
  /** Argument table rows, drawn as `name = value` in the node body. */
  args?: Array<[string, string]>;
  /**
   * Constant-input chips (weights / biases), drawn in the node body above `args`.
   *
   * A chip row is `name` in bold followed by the value with **no `=` sign**:
   * shape text starts with `〈` (`〈3×3×1×1〉`) and is drawn as `name value`; a
   * scalar (`0.5`, `3`) keeps Netron's `name = value` form. `core.ts` decides
   * from that leading `〈`.
   */
  chips?: Array<[string, string]>;
  /** Per-chip weight status. Omitted for single views and unchanged weights. */
  weightStatus?: DiffStatus[];
  /** Diff highlight. `'same'`/undefined draw the node unchanged. */
  status?: DiffStatus;
}

/** One directed edge to draw with the vendored Netron grapher kernel. */
export interface RenderEdge {
  /** Source node id (`RenderNode.id`). */
  from: string;
  /** Target node id (`RenderNode.id`). */
  to: string;
  /** Optional edge label, drawn at the edge midpoint. */
  label?: string;
  /** Diff highlight for the edge stroke. */
  status?: DiffStatus;
}

/** A point in graph coordinates (unzoomed SVG user units). */
export interface Point {
  x: number;
  y: number;
}

/** An axis-aligned rectangle in graph coordinates. */
export interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Node-centre coordinates keyed by `RenderNode.id`.
 *
 * Centre convention matches grapher: `Node.x/y` is the centre of the box and
 * `Node.update()` writes `translate(x - width/2, y - height/2)`.
 */
export type LayoutMap = Record<string, Point>;

/**
 * Dagre's complete polyline for an edge, in graph coordinates. The interior
 * waypoints carry the bends needed by Netron's curve renderer. Look routes up
 * with `edgeRouteKey(from, to)`.
 */
export type EdgeRoutes = Record<string, Point[]>;
