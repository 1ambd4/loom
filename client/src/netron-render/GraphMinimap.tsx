import { useMessages } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { Map as MapIcon } from "lucide-react";

import type { GraphHandle, ViewportSnapshot } from "./core";
import type { DiffStatus, Point, RenderEdge, RenderNode } from "./types";

const VIEW_WIDTH = 184;
const VIEW_HEIGHT = 112;
const MIN_NODE_WIDTH = 1.6;
const MIN_NODE_HEIGHT = 1.2;

interface GraphMinimapProps {
  handle: GraphHandle;
  nodes: RenderNode[];
  edges: RenderEdge[];
  selectedId?: string | null;
  onNavigate: (point: Point) => void;
}

const fixed = (value: number): string =>
  Number.isFinite(value) ? value.toFixed(2) : "0";

export function GraphMinimap({
  handle,
  nodes,
  edges,
  selectedId,
  onNavigate,
}: GraphMinimapProps): JSX.Element | null {
  const { graph } = useMessages();
  const [snapshot, setSnapshot] = useState<ViewportSnapshot | null>(() =>
    handle.getViewportSnapshot(),
  );
  const pointer = useRef<number | null>(null);

  useEffect(() => {
    const refresh = () => setSnapshot(handle.getViewportSnapshot());
    refresh();
    const unsubscribe = handle.subscribeViewport(refresh);
    const observer = new ResizeObserver(refresh);
    observer.observe(handle.host);
    return () => {
      observer.disconnect();
      unsubscribe();
    };
  }, [handle]);

  const geometry = useMemo(() => {
    if (!snapshot) return null;
    const { content } = snapshot;
    const width = Math.max(1, content.width);
    const height = Math.max(1, content.height);
    const x = (value: number) => ((value - content.x) / width) * VIEW_WIDTH;
    const y = (value: number) => ((value - content.y) / height) * VIEW_HEIGHT;
    const positions = new Map<string, { x: number; y: number }>();
    const paths: Record<DiffStatus, string[]> = {
      same: [],
      changed: [],
      added: [],
      removed: [],
    };
    const nodePaths = new Map<string, string>();

    for (const spec of nodes) {
      const node = handle.nodeMap.get(spec.id);
      if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.y))
        continue;
      const cx = x(node.x);
      const cy = y(node.y);
      positions.set(spec.id, { x: cx, y: cy });
      const nodeWidth = Math.max(
        MIN_NODE_WIDTH,
        (Math.max(1, node.width) / width) * VIEW_WIDTH,
      );
      const nodeHeight = Math.max(
        MIN_NODE_HEIGHT,
        (Math.max(1, node.height) / height) * VIEW_HEIGHT,
      );
      const left = cx - nodeWidth / 2;
      const top = cy - nodeHeight / 2;
      const path = `M${fixed(left)} ${fixed(top)}h${fixed(nodeWidth)}v${fixed(nodeHeight)}h-${fixed(nodeWidth)}Z`;
      paths[spec.status ?? "same"].push(path);
      nodePaths.set(spec.id, path);
    }

    const edgePath = edges
      .map((edge) => {
        const from = positions.get(edge.from);
        const to = positions.get(edge.to);
        return from && to
          ? `M${fixed(from.x)} ${fixed(from.y)}L${fixed(to.x)} ${fixed(to.y)}`
          : "";
      })
      .join("");

    return {
      edgePath,
      paths: Object.fromEntries(Object.entries(paths).map(([status, parts]) => [status, parts.join("")])) as Record<DiffStatus, string>,
      nodePaths,
    };
  }, [
    edges,
    handle,
    nodes,
    snapshot?.content.height,
    snapshot?.content.width,
    snapshot?.content.x,
    snapshot?.content.y,
  ]);

  if (!snapshot || !geometry) return null;
  const selectedPath = selectedId ? geometry.nodePaths.get(selectedId) : undefined;
  const contentWidth = Math.max(1, snapshot.content.width);
  const contentHeight = Math.max(1, snapshot.content.height);
  const viewportX =
    ((snapshot.visible.x - snapshot.content.x) / contentWidth) * VIEW_WIDTH;
  const viewportY =
    ((snapshot.visible.y - snapshot.content.y) / contentHeight) * VIEW_HEIGHT;
  const viewportWidth = (snapshot.visible.width / contentWidth) * VIEW_WIDTH;
  const viewportHeight =
    (snapshot.visible.height / contentHeight) * VIEW_HEIGHT;
  const viewport = {
    x: Math.max(0, Math.min(VIEW_WIDTH, viewportX)),
    y: Math.max(0, Math.min(VIEW_HEIGHT, viewportY)),
    width: Math.max(
      0,
      Math.min(VIEW_WIDTH - Math.max(0, viewportX), viewportWidth),
    ),
    height: Math.max(
      0,
      Math.min(VIEW_HEIGHT - Math.max(0, viewportY), viewportHeight),
    ),
  };

  const navigate = (element: HTMLElement, clientX: number, clientY: number) => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const horizontal = Math.max(
      0,
      Math.min(1, (clientX - rect.left) / rect.width),
    );
    const vertical = Math.max(
      0,
      Math.min(1, (clientY - rect.top) / rect.height),
    );
    onNavigate({
      x: snapshot.content.x + horizontal * snapshot.content.width,
      y: snapshot.content.y + vertical * snapshot.content.height,
    });
  };

  const keyboardNavigate = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const { visible, content } = snapshot;
    const centre = {
      x: visible.x + visible.width / 2,
      y: visible.y + visible.height / 2,
    };
    const stepX = Math.max(visible.width * 0.7, content.width * 0.04);
    const stepY = Math.max(visible.height * 0.7, content.height * 0.04);
    if (event.key === "ArrowLeft") centre.x -= stepX;
    else if (event.key === "ArrowRight") centre.x += stepX;
    else if (event.key === "ArrowUp") centre.y -= stepY;
    else if (event.key === "ArrowDown") centre.y += stepY;
    else return;
    event.preventDefault();
    onNavigate({
      x: Math.max(content.x, Math.min(content.x + content.width, centre.x)),
      y: Math.max(content.y, Math.min(content.y + content.height, centre.y)),
    });
  };

  return (
    <aside className="graph-minimap" aria-label={graph.minimapLabel}>
      <div className="graph-minimap-header">
        <span className="graph-minimap-title">
          <MapIcon aria-hidden />
          {graph.minimap}
        </span>
        <span className="graph-minimap-scale">
          {Math.round(snapshot.scale * 100)}%
        </span>
      </div>
      <button
        type="button"
        className="graph-minimap-surface"
        aria-label={graph.minimapNavigation}
        title={graph.minimapHint}
        onKeyDown={keyboardNavigate}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          pointer.current = event.pointerId;
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          navigate(event.currentTarget, event.clientX, event.clientY);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          if (pointer.current !== event.pointerId) return;
          navigate(event.currentTarget, event.clientX, event.clientY);
          event.preventDefault();
        }}
        onPointerUp={(event) => {
          if (pointer.current !== event.pointerId) return;
          pointer.current = null;
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }}
        onPointerCancel={() => {
          pointer.current = null;
        }}
      >
        <svg
          viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden
        >
          <path className="graph-minimap-edges" d={geometry.edgePath} />
          {(Object.keys(geometry.paths) as DiffStatus[]).map((status) => (
            <path
              key={status}
              className={`graph-minimap-nodes graph-minimap-nodes-${status}`}
              d={geometry.paths[status]}
            />
          ))}
          {selectedPath && (
            <path
              className="graph-minimap-selected"
              d={selectedPath}
            />
          )}
          <rect
            className="graph-minimap-viewport"
            x={viewport.x}
            y={viewport.y}
            width={viewport.width}
            height={viewport.height}
            rx={2}
          />
        </svg>
      </button>
    </aside>
  );
}
