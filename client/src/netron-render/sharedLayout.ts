import {
  frontRankBox,
  layoutUnion,
  layoutUnionInWorker,
  unionBox,
} from "./core";
import { WORKER_LAYOUT_THRESHOLD } from "./layoutWorker";
import type { NodeBox, RenderEdge, RenderNode } from "./types";
import type { UnionLayout } from "./core";

export type NodeSizes = Record<string, { width: number; height: number }>;
export type SharedLayout = UnionLayout & { contentBox: NodeBox; openingBox?: NodeBox; openBox?: NodeBox };
type Side = "left" | "right";
interface LayoutSide {
  nodes: RenderNode[];
  edges: RenderEdge[];
  inputs: { node_id: string }[];
}

/** Each visible pane contributes its measurements once, then both await one layout. */
export function createSharedLayout(panes: Record<Side, LayoutSide>) {
  const controller = new AbortController();
  let sizesBySide: Partial<Record<Side, NodeSizes>> = {};
  let result: Promise<SharedLayout> | undefined;
  let settled: SharedLayout | undefined;
  let resolveMeasured: (() => void) | undefined;
  let rejectMeasured: ((reason: unknown) => void) | undefined;
  let mounts = 0;

  async function measure(side: Side, sizes: NodeSizes): Promise<SharedLayout> {
    if (controller.signal.aborted) throw controller.signal.reason;
    if (settled) return settled;
    sizesBySide[side] = sizes;
    if (!result) {
      result = new Promise<void>((resolve, reject) => {
        resolveMeasured = resolve;
        rejectMeasured = reject;
      }).then(async () => {
        if (controller.signal.aborted) throw controller.signal.reason;
        const left = sizesBySide.left!;
        const right = sizesBySide.right!;
        const union: NodeSizes = Object.assign(Object.create(null), left);
        for (const [id, size] of Object.entries(right)) {
          const previous = union[id];
          union[id] = previous ? {
            width: Math.max(previous.width, size.width),
            height: Math.max(previous.height, size.height),
          } : size;
        }
        const args = [panes.left.nodes, panes.right.nodes, panes.left.edges, panes.right.edges, union] as const;
        const layout = (panes.left.nodes.length + panes.right.nodes.length >= WORKER_LAYOUT_THRESHOLD)
          ? await layoutUnionInWorker(...args, controller.signal)
          : layoutUnion(...args);
        if (controller.signal.aborted) throw controller.signal.reason;
        const first = panes.left.inputs.find((port) => left[port.node_id]) ?? panes.right.inputs.find((port) => right[port.node_id]);
        const centre = first && layout.coords[first.node_id];
        const extent = first && union[first.node_id];
        settled = {
          ...layout,
          contentBox: unionBox(layout.coords, union, layout.routes),
          openingBox: centre && extent ? {
            x: centre.x - extent.width / 2, y: centre.y - extent.height / 2,
            width: extent.width, height: extent.height,
          } : undefined,
          openBox: frontRankBox(layout.coords, union) ?? undefined,
        };
        sizesBySide = {};
        return settled;
      });
    }
    if (sizesBySide.left && sizesBySide.right) resolveMeasured?.();
    return result;
  }

  return {
    measure,
    get layout() { return settled; },
    get failed() { return controller.signal.aborted; },
    cancel,
    retain() {
      mounts++;
      return () => {
        mounts--;
        // Ignore StrictMode's immediate cleanup/setup replay of the same build.
        queueMicrotask(() => { if (!mounts) cancel(); });
      };
    },
  };

  function cancel(reason?: unknown) {
    controller.abort(reason);
    rejectMeasured?.(controller.signal.reason);
  }
}

export type SharedLayoutCoordinator = ReturnType<typeof createSharedLayout>;
