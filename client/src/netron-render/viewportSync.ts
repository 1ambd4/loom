import type { Point } from "./types";
import type { GraphHandle } from "./core";

/** One instance per diff workspace. Both canvases have the same graph origin. */
export function createViewportSync() {
  const panes = new Map<GraphHandle, {
    adjusted: boolean;
    setAdjusted: (adjusted: boolean) => void;
    left: number;
    top: number;
  }>();

  function publish(source: GraphHandle, adjusted: boolean) {
    if (!panes.has(source)) return;
    for (const [handle, pane] of panes) {
      if (handle !== source) handle.followViewport(source);
      pane.adjusted = adjusted;
      pane.setAdjusted(adjusted);
      // A scroll event arrives asynchronously, even for assignments made here.
      // Remember the actual (possibly clamped or rounded) offsets on each side.
      pane.left = handle.host.scrollLeft;
      pane.top = handle.host.scrollTop;
    }
  }

  // Union coordinates include nodes that only exist on the opposite side.
  let pending: Point | undefined;
  function focus(point: Point) {
    const source = panes.keys().next().value;
    if (!source) {
      pending = point;
      return;
    }
    source.focusPoint(point);
    publish(source, true);
    pending = undefined;
  }

  function connect(handle: GraphHandle, setAdjusted: (value: boolean) => void) {
    const peer = panes.keys().next().value;
    const { host } = handle;
    const pane = { adjusted: false, setAdjusted, left: host.scrollLeft, top: host.scrollTop };
    panes.set(handle, pane);
    if (peer) publish(peer, panes.get(peer)!.adjusted);
    if (pending) focus(pending);

    const scroll = () => {
      if (host.scrollLeft === pane.left && host.scrollTop === pane.top) return;
      publish(handle, true);
    };
    host.addEventListener("scroll", scroll, { passive: true });
    return () => {
      host.removeEventListener("scroll", scroll);
      panes.delete(handle);
    };
  }

  return { connect, publish, focus };
}

export type ViewportSync = ReturnType<typeof createViewportSync>;
