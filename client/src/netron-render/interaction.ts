/**
 * Pointer interaction for a graph: drag to pan, wheel to scroll, Ctrl/⌘+wheel to zoom.
 *
 * Kept out of `core.ts` so that module stays a pure "build a graph / transform
 * the viewport" layer, and out of `NetronGraph.tsx` so it can be exercised
 * without React. It only talks to `GraphHandle`'s viewport API.
 *
 * Listeners live on the SCROLL CONTAINER (`handle.host`), not the `<svg>`: the
 * svg is sized to the whole graph and lives inside the scrolling pane, so
 * wheel/drag over the scrollbar or over the empty margin must still work.
 *
 * Behaviour, and why:
 *
 * - **Plain wheel scrolls the pane**, and the browser does it for us: the host
 *   is a real scroll container, so we simply do not intercept the event. This is
 *   what every other app doing this (Netron included) does, and it means a
 *   two-finger trackpad scroll pans the graph at the platform's own momentum and
 *   speed instead of being re-implemented slightly wrong.
 * - **Ctrl/⌘ + wheel zooms**, anchored on the pointer (not the pane centre).
 *   Zooming about the centre makes whatever the user is pointing at slide away,
 *   which feels broken on a large graph. The modifier is not arbitrary: it is
 *   what trackpad pinch and macOS "smart zoom" synthesize, and it is the
 *   convention every map/CAD tool and browser uses for "zoom instead of scroll".
 *   Only *this* combination is consumed with `preventDefault()` — both to stop
 *   the webview's own page zoom and because the browser would otherwise treat
 *   the same gesture as a scroll.
 * - **Left-drag pans** from anywhere, including on top of a node. Grabbing the
 *   background only would be more precise but far less forgiving on a dense
 *   graph where the background is a thin margin. Pointer capture starts only
 *   after the movement threshold: capturing on pointerdown retargets the whole
 *   gesture (including its `click`) to the host, so the graph would never see
 *   which node was clicked.
 * - **A drag must not also select a node.** A tiny movement threshold decides
 *   which gesture it was; when the threshold is crossed the following `click`
 *   is swallowed in the capture phase, before the node-click delegation in
 *   `NetronGraph.tsx` (which listens on the host, i.e. an ancestor) sees it.
 * - `touch-action: none` on the host plus pointer capture keeps a drag alive
 *   when the cursor leaves the pane, which is normal for a fast pan.
 */

import { clampScale, type GraphHandle } from "./core";

/** Movement in CSS pixels before a press becomes a drag rather than a click. */
const DRAG_THRESHOLD = 3;

/**
 * Ctrl/⌘ + wheel → zoom sensitivity.
 *
 * A mouse wheel notch is ~100px of `deltaY` (`deltaMode === 0`), and
 * `2^(100 * 0.002)` ≈ 1.15, i.e. ~15% per notch: fine enough to aim, coarse
 * enough to get somewhere. Line-mode (`deltaMode === 1`) deltas are ~3, so they
 * need a much larger factor to feel like the same step.
 */
const WHEEL_ZOOM_PIXEL = 0.002;
const WHEEL_ZOOM_LINE = 0.07;

export interface InteractionOptions {
  /**
   * Called when a drag actually moved the view. Lets the caller mark the pane as
   * "user positioned", so a later resize does not snap the view back to a fit.
   */
  onUserViewportChange?: () => void;
}

/**
 * Wire wheel + drag on a graph handle's scroll container.
 *
 * Returns the detach function; call it from the effect cleanup. The handle stays
 * usable afterwards.
 */
export function attachInteraction(
  handle: GraphHandle,
  options: InteractionOptions = {},
): () => void {
  const { host } = handle;
  const doc = host.ownerDocument;

  // `touch-action: none` is what lets pointermove keep firing on touch instead
  // of the browser turning the gesture into a native scroll. Drag-to-pan is
  // implemented through `scrollLeft/scrollTop`, so the browser must not also
  // consume the gesture.
  const previousTouchAction = host.style.touchAction;
  host.style.touchAction = "none";
  host.style.cursor = "grab";

  // ---------------------------------------------------------------------------
  // Wheel: scroll natively, zoom on Ctrl/⌘
  // ---------------------------------------------------------------------------

  /**
   * Pointer position in viewport pixels relative to the scroll container's box.
   *
   * `getBoundingClientRect()` (not `offsetX`) because `offsetX` is reported in
   * the user space of whichever child element was hit — and the graph's children
   * are scaled by the canvas size, not by a transform.
   */
  const localPoint = (event: WheelEvent | PointerEvent): { x: number; y: number } => {
    const rect = host.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  /**
   * `true` when this wheel event means "zoom", not "scroll".
   *
   * `ctrlKey` covers both Ctrl+wheel and the pinch gesture that trackpads and
   * macOS "smart zoom" synthesize (those arrive as `ctrlKey: true` with
   * `deltaMode: 0`). `metaKey` is included because ⌘ is the modifier macOS users
   * reach for; a plain two-finger scroll keeps both false and stays a scroll.
   */
  const isZoomGesture = (event: WheelEvent): boolean => event.ctrlKey || event.metaKey;

  const onWheel = (event: WheelEvent): void => {
    // Plain wheel: do nothing and let the scroll container handle it. The event
    // is left uncancelled on purpose — native scrolling is smoother (momentum,
    // platform speed, scroll chaining rules) than anything re-implemented here.
    if (!isZoomGesture(event)) {
      // Still a viewport change as far as the caller is concerned: once the user
      // has scrolled, a resize must not snap the view back to the opening fit.
      options.onUserViewportChange?.();
      return;
    }

    // `deltaMode` describes the unit: 0 = pixels, 1 = lines, 2 = pages.
    // Firefox and some Linux setups report line mode for a normal wheel.
    let factor: number;
    if (event.deltaMode === 1) {
      factor = Math.exp(-event.deltaY * WHEEL_ZOOM_LINE);
    } else if (event.deltaMode === 2) {
      // Pages are rare; treat as one wheel notch per page to stay predictable.
      factor = Math.exp(-Math.sign(event.deltaY) * 0.15);
    } else {
      factor = Math.exp(-event.deltaY * WHEEL_ZOOM_PIXEL);
    }
    if (!Number.isFinite(factor) || factor <= 0) return;

    // Clamp the *target* scale here rather than letting `zoomAt` silently
    // discard the whole gesture at the limit — a wheel event at the limit should
    // still be consumed, otherwise the webview zooms the whole page instead.
    const scale = handle.getScale();
    const effective = clampScale(scale * factor) / scale;
    if (Number.isFinite(effective) && effective !== 1) {
      const point = localPoint(event);
      handle.zoomAt(effective, point.x, point.y);
      options.onUserViewportChange?.();
    }
    // Consume the gesture even when clamped, so the webview never page-zooms and
    // the container never scrolls underneath a zoom.
    event.preventDefault();
  };

  host.addEventListener("wheel", onWheel, { passive: false });

  // ---------------------------------------------------------------------------
  // Drag to pan
  // ---------------------------------------------------------------------------

  /** Active drag state; `null` when no button is down. */
  let drag: { pointerId: number; x: number; y: number; moved: boolean } | null = null;
  /** Set when a drag ended, so the click that follows is swallowed once. */
  let swallowNextClick = false;

  const onPointerDown = (event: PointerEvent): void => {
    // Left button only. Middle/right stay free for the browser and for future
    // context menus; touch reports `button === 0` too, and dragging a finger
    // across a graph is the natural gesture there.
    if (event.button !== 0) return;
    // Never start a drag from a text selection attempt or from a control that
    // might live inside the SVG one day.
    if (event.defaultPrevented) return;
    // A second pointer means a multi-touch gesture we do not implement; letting
    // both pan would double every movement.
    if (drag !== null) return;

    // A drag that ends outside the pane never produces the click it meant to
    // swallow, so clear any stale flag here. Otherwise that flag would eat the
    // user's *next* click — a real node selection, silently lost.
    swallowNextClick = false;

    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    // Do not capture yet: pointer capture retargets pointerup AND click to the
    // host, so a simple click would lose its node target. Start capture only
    // once movement makes this a drag instead of a click.
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;

    if (!drag.moved) {
      // Sub-pixel jitter from a click should not turn into a pan.
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      host.style.cursor = "grabbing";
      // Capture now so the rest of the drag keeps arriving even if the pointer
      // leaves the pane. Synthetic/test environments may not implement it.
      try {
        host.setPointerCapture(event.pointerId);
      } catch {
        // Best-effort only; document-level move/up still handle the gesture.
      }
    }

    drag.x = event.clientX;
    drag.y = event.clientY;
    handle.panBy(dx, dy);
    options.onUserViewportChange?.();
    // Suppress text/image drag and the native drag ghost.
    event.preventDefault();
  };

  const endDrag = (event: PointerEvent): void => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    const moved = drag.moved;
    try {
      host.releasePointerCapture(event.pointerId);
    } catch {
      // Already released (pointercancel, element removed).
    }
    drag = null;
    host.style.cursor = "grab";
    // Only swallow a click that belongs to this gesture. `pointercancel` has no
    // following click, so the flag is cleared on the next capture-phase click in
    // any case (see below) and cannot leak.
    swallowNextClick = moved;
  };

  const onPointerCancel = (event: PointerEvent): void => {
    // A cancelled gesture must not pan on: drop the state without swallowing a
    // click that will never come.
    if (drag === null || event.pointerId !== drag.pointerId) return;
    drag = null;
    host.style.cursor = "grab";
  };

  /**
   * Capture-phase click: runs before the node-click delegation on the host.
   *
   * `stopPropagation` alone would leave the event visible to listeners on the
   * same element, so the SVG gets no other click handler — keep it that way.
   */
  const onClickCapture = (event: MouseEvent): void => {
    if (!swallowNextClick) return;
    swallowNextClick = false;
    event.stopPropagation();
    event.preventDefault();
  };

  host.addEventListener("pointerdown", onPointerDown);
  // Listen on the document so the first few pixels of a drag are not lost if
  // the pointer crosses the pane edge before capture has been activated.
  doc.addEventListener("pointermove", onPointerMove);
  host.addEventListener("pointerup", endDrag);
  host.addEventListener("pointercancel", onPointerCancel);
  host.addEventListener("click", onClickCapture, true);
  // A pointer that leaves the window mid-drag fires `pointerup` outside; the
  // capture makes that still arrive, but guard against a stuck "grabbing".
  doc.addEventListener("pointerup", endDrag);

  return (): void => {
    host.removeEventListener("wheel", onWheel);
    host.removeEventListener("pointerdown", onPointerDown);
    doc.removeEventListener("pointermove", onPointerMove);
    host.removeEventListener("pointerup", endDrag);
    host.removeEventListener("pointercancel", onPointerCancel);
    host.removeEventListener("click", onClickCapture, true);
    doc.removeEventListener("pointerup", endDrag);
    host.style.touchAction = previousTouchAction;
    host.style.removeProperty("cursor");
  };
}
