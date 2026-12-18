import { useMessages } from "@/lib/i18n";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  forwardRef,
} from "react";

import { buildAndMeasure, applyPresetLayout, createGraph, createHandle, layoutSingle, localizeDiffTooltips, markDifferences, markPerformance, nextGraphPrefix } from "./core";
import type { GraphHandle } from "./core";
import type { SharedLayoutCoordinator, NodeSizes } from "./sharedLayout";
import type { ViewportSync } from "./viewportSync";
import { attachInteraction } from "./interaction";
import { GraphMinimap } from "./GraphMinimap";
import { publishSpans, resetSpans, timeSpan } from "./perf";
import type { NodeBox, PerformanceMark, RenderEdge, RenderNode } from "./types";

// The stylesheets are imported by `core.ts`, which measures text with them —
// importing them here too would be redundant (same module graph) but harmless.

export interface NetronGraphProps {
  nodes: RenderNode[];
  edges: RenderEdge[];
  /** Coordinates derived once from the two actual SVG canvases. */
  sharedLayout?: SharedLayoutCoordinator;
  side?: "left" | "right";
  onReady?: () => void;
  onError?: (error: unknown) => void;
  viewportSync?: ViewportSync;
  selectedId?: string | null;
  /** 当前范围的节点成本。独立于 nodes，调整范围或选中项时不重建图。 */
  perfMarks?: ReadonlyMap<string, PerformanceMark>;
  /** 在节点体中显示算子属性；默认隐藏。权重与常量 chips 独立显示。 */
  showAttributes?: boolean;
  /** Show the interactive whole-graph overview in the lower-right corner. */
  showMinimap?: boolean;
  onScale?: (scale: number) => void;
  onNodeClick?: (id: string) => void;
  /** Click on the canvas outside any node (and outside a pan gesture). */
  onBackgroundClick?: () => void;
  className?: string;
}

/**
 * Imperative surface exposed to the toolbar (zoom buttons, fit).
 *
 * The grapher owns its own pan/zoom transform, so React cannot drive it through
 * props without rebuilding the whole graph; a ref is the only sane channel.
 * The handle is `null` until the first build completes.
 */
export interface NetronGraphHandle {
  focusNode: (id: string) => void;
  /** Fit the whole graph into the viewport with default padding. */
  fit: () => void;
  /** Multiply the current zoom by `factor` (clamped by core.ts). */
  zoomBy: (factor: number) => void;
  /** Restore the initial fit-to-viewport transform. */
  resetZoom: () => void;
}

/**
 * Thin React wrapper around the vendored Netron grapher.
 *
 * Ownership: React renders exactly one empty `<div class="netron-graph">`; every
 * child of that div (`<svg>`, `<defs>`, all node/edge groups) is created and
 * destroyed imperatively by grapher. Nothing inside is ever reconciled by React,
 * which is what keeps StrictMode's double-mount harmless.
 *
 * The graph is rebuilt when its nodes, edges or shared layout change.
 * Pass memoised arrays to avoid gratuitous rebuilds.
 */
export const NetronGraph = forwardRef<NetronGraphHandle, NetronGraphProps>(
  function NetronGraph(props, ref): JSX.Element {
  const { nodes, edges, sharedLayout, side, viewportSync, className, showAttributes = false, showMinimap = true } = props;
  const { diff, graph: copy } = useMessages();
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const diffRef = useRef(diff);
  diffRef.current = diff;
  const hostRef = useRef<HTMLDivElement>(null);
  // The live handle, kept in a ref so the imperative surface below never
  // re-creates when the graph rebuilds.
  const handleRef = useRef<GraphHandle | null>(null);
  const pendingFocus = useRef<string | null>(null);
  const ready = useRef(false);
  const drawn = useRef(false);
  const [minimapHandle, setMinimapHandle] = useState<GraphHandle | null>(null);

  function focusNode(id: string) {
    if (!ready.current) {
      pendingFocus.current = id;
      return;
    }
    const handle = handleRef.current;
    const node = handle?.nodeMap.get(id);
    if (handle && node) {
      userAdjustedRef.current = true;
      handle.focusPoint({ x: node.x, y: node.y });
    }
  }

  // True once the user has panned or zoomed this graph. Resizing the window must
  // not re-fit a view the user positioned — but an explicit "fit"/"reset" puts
  // the view back under our control, so it clears the flag again.
  const userAdjustedRef = useRef(false);

  // Keep the latest callback in a ref so changing it does not rebuild the graph.
  const selectedIdRef = useRef(props.selectedId);
  const perfMarksRef = useRef(props.perfMarks);
  const onNodeClickRef = useRef(props.onNodeClick);
  const onBackgroundClickRef = useRef(props.onBackgroundClick);
  const callbacks = useRef(props);
  callbacks.current = props;
  onNodeClickRef.current = props.onNodeClick;
  onBackgroundClickRef.current = props.onBackgroundClick;
  perfMarksRef.current = props.perfMarks;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    // `alive` guards every await: React 18 StrictMode mounts, unmounts and
    // remounts effects in dev, and the first mount's async pipeline keeps
    // running against a detached host after cleanup. Its results must be dropped.
    const controller = new AbortController();
    const { signal } = controller;
    let alive = true;
    let openBox: NodeBox | undefined;
    let contentBox: NodeBox | undefined;
    let prepareFrame = 0;
    setStatus("loading");
    let disconnect: (() => void) | undefined;
    // Diagnostic: how many times this component's effect has run. A single
    // `<NetronGraph>` mount that renders the whole pipeline twice means something
    // is remounting it, not that the pipeline is slow.
    const w = window as Window & { __loomGraphEffectRuns?: number };
    w.__loomGraphEffectRuns = (w.__loomGraphEffectRuns ?? 0) + 1;
    const { graph, nodeMap } = createGraph({ nodes, edges }, { showAttributes });
    const handle = createHandle(graph, nodeMap, host, (scale) => {
      host.classList.toggle("perf-hide-labels", scale < 0.55);
      props.onScale?.(scale);
    });
    handleRef.current = handle;
    const prefix = nextGraphPrefix();
    // One span list per build: the harness reads the latest render's timings.
    resetSpans();

    const render = async (): Promise<void> => {
      // Host must be on screen here: `getBBox()` returns a bogus 14x8 for
      // unrendered text, silently collapsing the layout. See `core.ts`.
      await buildAndMeasure(handle, host, prefix, signal);
      if (!alive) return;

      if (sharedLayout && side) {
        const sizes: NodeSizes = Object.create(null);
        for (const [id, { width, height }] of nodeMap) sizes[id] = { width, height };
        const layout = await timeSpan("shared-layout", () => sharedLayout.measure(side, sizes));
        if (!alive) return;
        openBox = layout.openBox;
        contentBox = layout.contentBox;
        if (layout.openingBox) handle.setOpeningBox(layout.openingBox);
        await timeSpan("preset-layout", () => applyPresetLayout(handle, layout.coords, layout.routes));
      } else {
        await timeSpan("layout", () => layoutSingle(graph, signal), () => ({ nodes: graph.nodes.size, edges: graph.edges.size }));
      }
      if (!alive) return;

      // Only now do the nodes become visible (`opacity:0` until `update()`).
      // Awaited on purpose: `update()` walks every node and edge and writes
      // `transform`/`d`/text positions — on a 1400-node graph that is the single
      // most expensive phase, and a floating promise would leave it outside the
      // measured spans (and let the opening view race the first paint).
      await timeSpan("update", () => graph.update());
      if (!alive) return;

      markDifferences(handle, nodes);
      localizeDiffTooltips(handle, nodes, diffRef.current);
      drawn.current = true;
      if (perfMarksRef.current) markPerformance(handle, perfMarksRef.current);
      if (selectedIdRef.current) {
        nodeMap.get(selectedIdRef.current)?.element?.classList.add("diff-focused");
      }

      // One more frame so the browser has the post-update geometry, then set the
      // opening view. A diff view opens at the same readable scale on a shared
      // input box (or the union's front rank for input-less graphs); a single
      // view opens on its own front rank, like Netron's `restore()`.
      //
      // Skip when the user already panned/zoomed: the build takes a couple of
      // frames, and snapping the view away from them right after they grabbed
      // it is exactly the "it does not stick" feeling.
      prepareFrame = requestAnimationFrame(() => {
        if (!alive) return;
        // The handle prefers `openingBox` over `openBox`. Single views provide
        // neither and get their own front rank.
        handle.prepare(openBox, null, contentBox);
        ready.current = true;
        detachInteraction = addInteraction();
        setMinimapHandle(handle);
        if (pendingFocus.current !== null) {
          focusNode(pendingFocus.current);
          pendingFocus.current = null;
        }
        disconnect = viewportSync?.connect(handle, (adjusted) => {
          userAdjustedRef.current = adjusted;
        });
        host.dataset.graphReady = "true";
        if (!sharedLayout) setStatus("ready");
        publishSpans();
        callbacks.current.onReady?.();
      });
    };

    render().catch((reason: unknown) => {
      if (!alive) return;
      if (callbacks.current.onError) callbacks.current.onError(reason);
      else {
        console.error("[netron-render]", reason);
        setStatus("error");
      }
    });

    // Only enable gestures once the canvas has real coordinates. Resizing after
    // a user has positioned the view must not reset their scroll offset.
    userAdjustedRef.current = false;
    let detachInteraction: (() => void) | undefined;
    const addInteraction = () => attachInteraction(handle, {
      onUserViewportChange: () => {
        userAdjustedRef.current = true;
        viewportSync?.publish(handle, true);
      },
    });

    // Event delegation: grapher has no public click API for nodes.
    const handleClick = (event: MouseEvent): void => {
      const target = event.target as Element | null;
      const group = target?.closest("g.node");
      if (!group || !host.contains(group)) {
        onBackgroundClickRef.current?.();
        return;
      }
      // Built DOM carries its spec id as `data-node-id` (see core.ts).
      const id = group.getAttribute("data-node-id") ?? group.id;
      if (id) onNodeClickRef.current?.(id);
    };
    host.addEventListener("click", handleClick);

    // Keep the opening view sensible when the panel is resized. Coalesced into
    // one rAF per frame: `fit()` forces a layout via `getBBox()`.
    //
    // Resizing re-applies the same *opening* rule (front rank at a readable
    // scale) rather than a whole-graph fit: a window drag is not a request to
    // zoom out to 0.05. Diff panes use the shared box for the same reason as the
    // initial view — a per-pane fit would undo the shared layout.
    //
    // `prepare()` re-measures the canvas, so it is also the correct call after the
    // pane changed size (the canvas CSS size depends on the new host box).
    let resizeFrame = 0;
    // The first ResizeObserver callback fires right after construction, i.e. while
    // the initial `render()` is still building. Re-applying the opening view then
    // would run `frontRankBox()` against a graph with no coordinates yet and fall
    // back to `fit()` — exactly the behaviour we are removing. The initial view is
    // set by `render()` instead, so skip observations until it has run once.
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (!alive || !ready.current) return;
            // Leave a user-positioned view alone — resizing the window is not a
            // request to reset the pan.
            if (userAdjustedRef.current) return;
            cancelAnimationFrame(resizeFrame);
            resizeFrame = requestAnimationFrame(() => {
              if (!alive) return;
              // Re-check: the user may have grabbed the graph between the
              // observation and this frame.
              if (userAdjustedRef.current) return;
              handle.prepare(openBox, null, contentBox);
              viewportSync?.publish(handle, false);
            });
          });
    observer?.observe(host);

    return () => {
      alive = false;
      controller.abort();
      delete host.dataset.graphReady;
      cancelAnimationFrame(prepareFrame);
      cancelAnimationFrame(resizeFrame);
      observer?.disconnect();
      host.removeEventListener("click", handleClick);
      disconnect?.();
      detachInteraction?.();
      // Drop the whole SVG subtree. grapher registers no global listeners, so
      // this is complete teardown — confirmed by the report (§7.3).
      handle.destroy();
      setMinimapHandle((current) => (current === handle ? null : current));
      handleRef.current = null;
      ready.current = false;
      drawn.current = false;
    };
  }, [nodes, edges, sharedLayout, side, viewportSync, showAttributes, props.onScale, attempt]);

  useEffect(() => {
    const handle = handleRef.current;
    if (handle && drawn.current) localizeDiffTooltips(handle, nodes, diff);
  }, [diff, nodes]);

  // Selection can change while the asynchronous build is still measuring.
  useEffect(() => {
    const map = handleRef.current?.nodeMap;
    if (selectedIdRef.current) map?.get(selectedIdRef.current)?.element?.classList.remove("diff-focused");
    selectedIdRef.current = props.selectedId;
    if (props.selectedId) map?.get(props.selectedId)?.element?.classList.add("diff-focused");
  }, [props.selectedId]);

  useEffect(() => {
    const handle = handleRef.current;
    if (handle && drawn.current) markPerformance(handle, props.perfMarks);
  }, [props.perfMarks]);

  useImperativeHandle(
    ref,
    () => {
      const update = (adjusted: boolean, action: (handle: GraphHandle) => void) => {
        const handle = handleRef.current;
        if (!handle || !ready.current) return;
        userAdjustedRef.current = adjusted;
        action(handle);
        viewportSync?.publish(handle, adjusted);
      };
      return {
        focusNode,
        fit: () => update(false, handle => handle.fit(undefined, sharedLayout?.layout?.contentBox)),
        zoomBy: (factor) => update(true, handle => handle.zoomBy(factor)),
        resetZoom: () => update(false, handle => handle.resetZoom()),
      };
    },
    [viewportSync, sharedLayout],
  );

  return (
    <div
      className={
        className
          ? `netron-graph-shell ${className}`
          : "netron-graph-shell"
      }
    >
      <div ref={hostRef} className="netron-graph" />
      {!sharedLayout && status === "loading" && (
        <div role="status" className="pointer-events-none absolute inset-0 grid place-content-center text-xs text-muted-foreground">{copy.drawing}</div>
      )}
      {status === "error" && (
        <div role="alert" className="absolute inset-0 grid place-content-center gap-2 bg-background p-4 text-center text-sm">
          <p>{copy.layoutFailed}</p>
          <button type="button" className="text-primary underline" onClick={() => setAttempt((n) => n + 1)}>{copy.retryLayout}</button>
        </div>
      )}
      {showMinimap && minimapHandle && (
        <GraphMinimap
          handle={minimapHandle}
          nodes={nodes}
          edges={edges}
          selectedId={props.selectedId}
          onNavigate={(point) => {
            const handle = handleRef.current;
            if (!handle) return;
            userAdjustedRef.current = true;
            handle.panTo(point);
            viewportSync?.publish(handle, true);
          }}
        />
      )}
    </div>
  );
  },
);
