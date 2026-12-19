import { useMessages } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Activity, Workflow } from "lucide-react";
import { SplitPane } from "@/components/layout";
import { NodeSearch } from "./NodeSearch";
import { Spinner } from "@/components/Spinner";
import { DiffSummaryPanel } from "@/components/panels/DiffSummaryPanel";
import {
  useNodeDetailCache,
  WorkspaceInspector,
} from "@/components/panels/Inspector";
import {
  ProfileControls,
  ProfilePanel,
  ProfileTimeline,
} from "@/components/PerformanceWorkspace";
import { useProfile } from "@/lib/useProfile";
import { cn } from "@/lib/utils";
import {
  NetronGraph,
  type NetronGraphHandle,
} from "@/netron-render/NetronGraph";
import { createViewportSync } from "@/netron-render/viewportSync";
import {
  createSharedLayout,
  type SharedLayoutCoordinator,
} from "@/netron-render/sharedLayout";
import type { RenderNode } from "@/netron-render/types";
import type { DiffView, GraphView } from "@/types/loom";

export function Loading({ label }: { label: string }) {
  return (
    <div className="flex h-full items-center justify-center gap-3">
      <Spinner label={label} />
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

// 点击节点只更新详情。保持节点数组引用稳定，避免重新测量和布局整张图。
function useGraphNodes(view: GraphView): RenderNode[] {
  return useMemo(
    () =>
      view.nodes.map(
        ({ id, label, category, args, chips, weightStatus, status }) => ({
          id,
          label,
          category: category ?? undefined,
          args,
          chips,
          status,
          weightStatus: weightStatus?.some((s) => s !== "same")
            ? weightStatus
            : undefined,
        }),
      ),
    [view.nodes],
  );
}

interface WorkspaceProps<T> {
  searchRef: RefObject<() => void>;
  graphRef: RefObject<NetronGraphHandle>;
  sidebarOpen: boolean;
  setSidebarOpen: (show: boolean) => void;
  onScale: (scale: number) => void;
  showAttributes: boolean;
  showMinimap: boolean;
  view: T & { session: number };
}

export function SingleWorkspace({
  searchRef,
  graphRef,
  view,
  sidebarOpen,
  setSidebarOpen,
  onScale,
  onnxVersion,
  showAttributes,
  showMinimap,
  profileLabelCount,
  perfMode,
  onModeChange,
  perfSidebar,
  setPerfSidebar,
}: WorkspaceProps<GraphView> & {
  onnxVersion: string | null;
  profileLabelCount: number;
  perfMode: boolean;
  onModeChange: (show: boolean) => void;
  perfSidebar: boolean;
  setPerfSidebar: (show: boolean) => void;
}) {
  const { graph } = useMessages();
  const [selectedId, select] = useState<string | null>(null);
  const [timeline, setTimeline] = useState(false);
  const detailCache = useNodeDetailCache();
  const nodes = useGraphNodes(view);
  const profile = useProfile(view, profileLabelCount);
  const selected =
    selectedId === null ? null : (profile.nodes.get(selectedId) ?? null);
  function focus(id: string) {
    select(id);
    graphRef.current?.focusNode(id);
  }
  function selectNode(id: string | null) {
    select(id);
    profile.selectEvent(null);
    if (id !== null && perfMode) setPerfSidebar(true);
  }
  return (
    <>
      <div
        role="group"
        aria-label={graph.modelView}
        className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-1.5"
      >
        <div className="flex items-center gap-0.5 rounded-lg bg-surface-inset-track p-0.5 shadow-inset-control">
          {(
            [
              [false, graph.viewModel, Workflow],
              [true, graph.profiling, Activity],
            ] as const
          ).map(([mode, label, Icon]) => (
            <button
              key={label}
              type="button"
              aria-pressed={perfMode === mode}
              onClick={() => onModeChange(mode)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                perfMode === mode
                  ? "bg-surface-inset-active text-foreground shadow-control"
                  : "text-muted-foreground hover:bg-surface-inset-hover hover:text-foreground",
              )}
            >
              <Icon className="size-3.5" aria-hidden />
              {label}
            </button>
          ))}
        </div>
        {perfMode && (
          <>
            <span aria-hidden className="h-5 w-px bg-border" />
            <ProfileControls
              profile={profile}
              timeline={timeline}
              onToggleTimeline={() => setTimeline(!timeline)}
            />
          </>
        )}
      </div>
      {perfMode && profile.error && (
        <p
          role="alert"
          className="shrink-0 border-b border-border bg-danger-subtle px-4 py-2 text-xs text-danger"
        >
          {profile.error}
        </p>
      )}
      <SplitPane
        className="flex-1"
        collapsed={perfMode ? !perfSidebar : !sidebarOpen}
        left={
          <>
            <NetronGraph
              ref={graphRef}
              onScale={onScale}
              nodes={nodes}
              perfMarks={perfMode ? profile.marks : undefined}
              selectedId={selectedId}
              edges={view.edges}
              onNodeClick={selectNode}
              onBackgroundClick={() => selectNode(null)}
              showAttributes={showAttributes}
              showMinimap={showMinimap}
              className="min-h-0 w-full flex-1"
            />
            {perfMode && timeline && profile.analysis && (
              <ProfileTimeline
                profile={profile}
                selectedId={selectedId}
                onEvent={(id) => {
                  profile.selectEvent(id);
                  const nodeId = profile.analysis?.nodeForEvent.get(id);
                  if (nodeId) focus(nodeId);
                  else select(null);
                  setPerfSidebar(true);
                }}
              />
            )}
          </>
        }
        right={
          <>
            <NodeSearch
              setSidebarOpen={perfMode ? setPerfSidebar : setSidebarOpen}
              searchRef={searchRef}
              left={view}
              onSelect={({ id }) => {
                selectNode(id);
                focus(id);
              }}
            />
            {perfMode ? (
              <ProfilePanel
                profile={profile}
                node={selected}
                onSelect={(id) => {
                  selectNode(id);
                  focus(id);
                }}
                onDeselect={() => selectNode(null)}
              />
            ) : (
              <WorkspaceInspector
                node={selected}
                cache={detailCache}
                model={{ session: view.session, side: "left" }}
                onBack={() => select(null)}
                meta={view.meta}
                onnxVersion={onnxVersion}
              />
            )}
          </>
        }
      />
    </>
  );
}

export function DiffWorkspace({
  graphRef,
  searchRef,
  view,
  sidebarOpen,
  setSidebarOpen,
  onScale,
  showAttributes,
  showMinimap,
}: WorkspaceProps<DiffView>) {
  const { graph } = useMessages();
  const [selected, setSelected] = useState<GraphView["nodes"][number] | null>(
    null,
  );
  const detailCache = useNodeDetailCache();
  const selectedId = selected?.id ?? null;
  const byId = useMemo(
    () => ({
      left: new Map(view.left.nodes.map((node) => [node.id, node])),
      right: new Map(view.right.nodes.map((node) => [node.id, node])),
    }),
    [view],
  );
  const added = useMemo(
    () => view.right.nodes.filter((n) => n.status === "added"),
    [view.right.nodes],
  );
  const removed = useMemo(
    () => view.left.nodes.filter((n) => n.status === "removed"),
    [view.left.nodes],
  );
  function select(id: string | null) {
    if (id === null) pendingFocus.current = null;
    setSelected(
      id === null ? null : (byId.left.get(id) ?? byId.right.get(id) ?? null),
    );
  }
  const [expandedWeightId, expandWeight] = useState<string | null>(null);
  const viewportSync = useMemo(createViewportSync, []);
  const left = useGraphNodes(view.left);
  const right = useGraphNodes(view.right);
  const [attempt, retry] = useState(0);
  const layout = useMemo(
    () =>
      createSharedLayout({
        left: { nodes: left, edges: view.left.edges, inputs: view.left.inputs },
        right: {
          nodes: right,
          edges: view.right.edges,
          inputs: view.right.inputs,
        },
      }),
    [view, left, right, showAttributes, attempt],
  );
  const [progress, setProgress] = useState<{
    build: SharedLayoutCoordinator;
    ready: number;
    failed?: boolean;
  }>();
  useEffect(() => layout.retain(), [layout]);
  const pendingFocus = useRef<string | null>(null);
  const failed = progress?.build === layout && progress.failed;
  const ready = progress?.build === layout && progress.ready >= 2;

  const selectedSide =
    selected && byId.right.get(selected.id) === selected ? "right" : "left";
  function focusPoint(id: string) {
    const point = layout.layout?.coords[id];
    if (point) viewportSync.focus(point);
    else pendingFocus.current = id;
  }
  function focus(id: string) {
    select(id);
    focusPoint(id);
  }
  const shared = {
    sharedLayout: layout,
    viewportSync,
    selectedId,
    showMinimap,
    onBackgroundClick: () => select(null),
    onReady: () => {
      if (pendingFocus.current) {
        const id = pendingFocus.current;
        pendingFocus.current = null;
        focusPoint(id);
      }
      setProgress((prev) =>
        prev?.build === layout
          ? { ...prev, ready: prev.ready + 1 }
          : { build: layout, ready: 1 },
      );
    },
    onError: (error: unknown) => {
      if (!layout.failed) console.error("[shared-layout]", error);
      layout.cancel(error);
      setProgress({ build: layout, ready: 0, failed: true });
    },
    className: "h-full w-full",
  };

  return (
    <SplitPane
      collapsed={!sidebarOpen}
      left={
        <div className="relative flex h-full min-h-0">
          {(["left", "right"] as const).map((side) => (
            <div
              key={side}
              className="flex min-w-0 flex-1 flex-col first:border-r first:border-border"
            >
              <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2">
                <span
                  className={cn(
                    "rounded-md px-1.5 text-[11px] font-semibold leading-[18px]",
                    side === "left"
                      ? "bg-primary-subtle text-primary"
                      : "bg-info-subtle text-info",
                  )}
                >
                  {side === "left" ? "A" : "B"}
                </span>
                <p className="truncate text-xs font-medium">
                  {view[side].meta.file_name}
                </p>
              </div>
              {!failed && (
                <NetronGraph
                  {...shared}
                  side={side}
                  onNodeClick={(id) => setSelected(byId[side].get(id) ?? null)}
                  ref={side === "left" ? graphRef : null}
                  onScale={side === "left" ? onScale : undefined}
                  nodes={side === "left" ? left : right}
                  edges={view[side].edges}
                  showAttributes={showAttributes}
                />
              )}
            </div>
          ))}
          {!ready && !failed && (
            <div className="pointer-events-none absolute inset-0">
              <Loading label={graph.sharedLayout} />
            </div>
          )}
          {failed && (
            <div
              role="alert"
              className="absolute inset-0 grid place-content-center gap-2 bg-background p-4 text-center text-sm"
            >
              <p>{graph.layoutFailed}</p>
              <button
                type="button"
                className="text-primary underline"
                onClick={() => retry((n) => n + 1)}
              >
                {graph.retryLayout}
              </button>
            </div>
          )}
        </div>
      }
      right={
        <>
          <NodeSearch
            setSidebarOpen={setSidebarOpen}
            searchRef={searchRef}
            left={view.left}
            right={view.right}
            onSelect={(node) => {
              setSelected(node);
              focusPoint(node.id);
            }}
          />
          {selected && (
            <WorkspaceInspector
              node={selected}
              cache={detailCache}
              model={{ session: view.session, side: selectedSide }}
              onBack={() => select(null)}
              comparisonSide={selectedSide === "right" ? "B" : "A"}
              meta={view[selectedSide].meta}
            />
          )}
          <div hidden={selected !== null} className="min-h-0 flex-1">
            <DiffSummaryPanel
              summary={view.summary}
              changes={view.changes}
              weights={view.weights}
              functions={view.functions}
              added={added}
              removed={removed}
              selectedId={selectedId}
              expandedWeightId={expandedWeightId}
              onSelectChange={focus}
              onSelectConsumer={focus}
              onSelectWeight={(id) =>
                expandWeight((current) => (current === id ? null : id))
              }
            />
          </div>
        </>
      }
    />
  );
}
