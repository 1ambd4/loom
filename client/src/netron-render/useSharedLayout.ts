/**
 * Shared-layout hook for the side-by-side diff view.
 *
 * The two panes must agree on two things or the comparison is useless:
 *
 * 1. **Node positions** — a node present on both sides has to sit at the exact
 *    same screen coordinate in both panes, otherwise the eye cannot track a
 *    "changed" node across the gap.
 * 2. **Viewport transform** — the same scale and the same centre. This is the
 *    part that is easy to miss: even with identical node coordinates, calling
 *    `fit()` in each pane fits each pane's *own* bbox. The left pane has nodes
 *    the right one lacks (and vice versa), so the bboxes differ, the scales
 *    differ, and the two graphs drift apart the moment they are drawn.
 *
 * So the pipeline is: measure every node headlessly → lay out ONE union graph
 * with dagre → derive the union bbox → hand both the coordinates and the bbox to
 * the two renders.
 *
 * Measurement and layout both need the DOM, so this runs in an effect and
 * reports `null` until the first pass completes.
 */

import { useEffect, useState } from "react";

import { frontRankBox, layoutUnion, measureNodeSizes, unionBox } from "./core";
import type { EdgeRoutes, LayoutMap, NodeBox, RenderEdge, RenderNode } from "./types";

/** What the two panes need to render a shared layout. */
export interface SharedLayout {
  /** Node-centre coordinates, identical for both panes. */
  coords: LayoutMap;
  /** Complete directed-edge routes shared by both panes, keyed by endpoints. */
  routes: EdgeRoutes;
  /** Graph-space box covering the union; both panes fit to this. */
  box: NodeBox;
  /** First graph input's box, shared by both panes as a readable opening view. */
  openingBox: NodeBox | null;
  /** Fallback when neither side declares an input; both panes frame this box. */
  openBox: NodeBox;
  /** Node sizes keyed by id (union max), for callers that need extents. */
  sizes: Record<string, { width: number; height: number }>;
}

/**
 * Lay out both sides of a diff as one graph.
 *
 * Returns `null` until the measurement pass finishes, and re-runs whenever the
 * node or edge identity changes. Callers must memoise their arrays (see
 * `DiffWorkspace`) or this re-measures on every render.
 */
export function useSharedLayout(
  leftNodes: RenderNode[],
  rightNodes: RenderNode[],
  leftEdges: RenderEdge[],
  rightEdges: RenderEdge[],
  leftPorts: { node_id: string }[],
  rightPorts: { node_id: string }[],
  showAttributes = false,
): SharedLayout | null {
  const [layout, setLayout] = useState<SharedLayout | null>(null);

  useEffect(() => {
    // StrictMode double-mounts effects; the first pass must not write state
    // after cleanup. `cancelled` gates every write, not just the last one.
    let cancelled = false;

    const run = async (): Promise<void> => {
      const sizes = await measureNodeSizes({
        nodes: [...leftNodes, ...rightNodes],
        edges: [],
        showAttributes,
      });
      if (cancelled) return;

      const { coords, routes } = layoutUnion(
        leftNodes,
        rightNodes,
        leftEdges,
        rightEdges,
        sizes,
      );
      if (cancelled) return;

      // The union's front rank is not necessarily the start of the primary
      // model: added branches and auxiliary inputs can make the first row wider
      // than the pane. Use the first declared graph input instead, measured on
      // its own rather than as part of the whole union rank. Prefer the left
      // model; fall back to the right when all left inputs were removed.
      const first = (ports: { node_id: string }[], side: RenderNode[]): RenderNode | undefined => {
        for (const port of ports) {
          const match = side.find(node => node.id === port.node_id && sizes[node.id]);
          if (match) return match;
        }
        return undefined;
      };
      const input = first(leftPorts, leftNodes) ?? first(rightPorts, rightNodes);
      const centre = input ? coords[input.id] : undefined;
      const extent = input ? sizes[input.id] : undefined;

      setLayout({
        coords,
        routes,
        box: unionBox(coords, sizes, routes),
        openingBox: centre && extent ? {
          x: centre.x - extent.width / 2,
          y: centre.y - extent.height / 2,
          width: extent.width,
          height: extent.height,
        } : null,
        openBox: frontRankBox(coords, sizes) ?? unionBox(coords, sizes),
        sizes,
      });
    };

    run().catch((error: unknown) => {
      // A blank diff view is worse than a console entry, but there is nothing
      // better to do here: measurement needs real text metrics and a real DOM.
      console.error("[shared-layout]", error);
    });

    return () => {
      cancelled = true;
    };
  }, [leftNodes, rightNodes, leftEdges, rightEdges, leftPorts, rightPorts, showAttributes]);

  return layout;
}
