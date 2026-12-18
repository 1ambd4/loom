import { LanguageProvider, useMessages } from "@/lib/i18n";
import { memo, useEffect, useRef, useState } from "react";
import {
  Columns2,
  FolderOpen,
  GitCompareArrows,
  HardDrive,
  PanelRight,
  Workflow,
  TriangleAlert,
  Maximize2,
  Minus,
  Plus,
  Search,
} from "lucide-react";

import { isMac } from "@/lib/platform";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/EmptyState";
import { ModelDropOverlay } from "@/components/ModelDropOverlay";
import { SettingsMenu } from "@/components/SettingsMenu";
import {
  StatusBar,
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
} from "@/components/layout";
import type { NetronGraphHandle } from "@/netron-render/NetronGraph";
import {
  SingleWorkspace,
  DiffWorkspace,
  Loading,
} from "@/components/GraphWorkspace";
import { describeCommandError, getBuildInfo } from "@/lib/api";
import {
  readProfileLabelCount,
  readShowAttributes,
  readShowMinimap,
  storeProfileLabelCount,
  storeShowAttributes,
  storeShowMinimap,
} from "@/lib/preferences";
import { useModelLoader, type ModelLoad } from "@/lib/useModelLoader";
import type { BuildInfo, GraphView } from "@/types/loom";

export function App(): JSX.Element {
  return (
    <LanguageProvider>
      <AppContent />
    </LanguageProvider>
  );
}

function AppContent(): JSX.Element {
  const { app } = useMessages();
  const { load, open, modelDrop, dismissModelDropError } = useModelLoader();
  const { mode } = load;
  const busy = load.status === "loading";
  const views =
    load.status !== "ready"
      ? []
      : load.mode === "single"
        ? [load.data]
        : [load.data.left, load.data.right];
  const activeView = views[0] ?? null;
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [profilePane, setProfilePane] = useState<{
    request: number;
    sidebar: boolean;
  } | null>(null);
  const activeProfilePane =
    load.status === "ready" &&
    load.mode === "single" &&
    profilePane?.request === load.request
      ? profilePane
      : null;
  const sidebarVisible = activeProfilePane?.sidebar ?? sidebarOpen;
  const [showAttributes, setShowAttributes] = useState(readShowAttributes);
  const [showMinimap, setShowMinimap] = useState(readShowMinimap);
  const [profileLabelCount, setProfileLabelCount] = useState(
    readProfileLabelCount,
  );
  const [zoom, setZoom] = useState(1);
  const graphRef = useRef<NetronGraphHandle>(null);
  const searchRef = useRef<() => void>(null);
  // 版本信息与解析用的 ONNX schema 版本都是编译期常量，启动时取一次即可。
  // 取不到不算错误：缺这些数字最多是「版本一行显示未知」，不该挡住打开模型。
  const [buildInfo, setBuildInfo] = useState<BuildInfo | null>(null);

  useEffect(() => {
    let cancelled = false;
    getBuildInfo()
      .then((info) => {
        if (!cancelled) setBuildInfo(info);
      })
      .catch(() => {
        // 忽略：见上面注释。
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const onnxVersion = buildInfo?.onnxVersion ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Toolbar>
        <div className="flex min-w-0 items-center gap-1">
          <div
            aria-label="Loom"
            className="mr-1 flex shrink-0 items-center gap-2 pr-1"
          >
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary-subtle text-primary">
              <Workflow className="size-4 stroke-[1.8]" aria-hidden />
            </span>
            <span className="text-[13px] font-semibold tracking-tight">
              Loom
            </span>
          </div>
          <ToolbarSeparator />
          <ToolbarButton
            icon={<FolderOpen />}
            onClick={() => open("single")}
            disabled={busy}
            variant="outline"
          >
            {app.openModel}
          </ToolbarButton>
          <ToolbarButton
            icon={<Columns2 />}
            onClick={() => open("diff")}
            disabled={busy}
          >
            {app.compareModels}
          </ToolbarButton>
        </div>

        <div className="flex items-center gap-1">
          <div className="flex items-center rounded-lg border border-border/80 bg-surface-inset-track p-0.5 shadow-inset-control">
            <ToolbarButton
              icon={<Minus />}
              className="size-7 p-0"
              disabled={!activeView}
              aria-label={app.zoomOut}
              onClick={() => graphRef.current?.zoomBy(1 / 1.25)}
            />
            <ToolbarButton
              className="h-7 w-14 px-0 tabular-nums text-foreground"
              disabled={!activeView}
              aria-label={app.resetZoom}
              title={app.resetZoomAndPosition}
              onClick={() => graphRef.current?.resetZoom()}
            >
              {activeView ? Math.round(zoom * 100) : 100}%
            </ToolbarButton>
            <ToolbarButton
              icon={<Plus />}
              className="size-7 p-0"
              disabled={!activeView}
              aria-label={app.zoomIn}
              onClick={() => graphRef.current?.zoomBy(1.25)}
            />
          </div>
          <ToolbarButton
            icon={<Maximize2 />}
            aria-label={app.fit}
            disabled={!activeView}
            onClick={() => graphRef.current?.fit()}
          />
        </div>

        <div className="flex items-center justify-end gap-1">
          <ToolbarButton
            icon={<Search />}
            aria-label={app.search}
            title={`${app.search} (${isMac() ? "⌘F" : "Ctrl+F"})`}
            disabled={!activeView}
            onClick={() => searchRef.current?.()}
          >
            {app.search}
            <kbd className="ml-1 rounded border border-border bg-card px-1.5 font-sans text-[11px] leading-[18px]">
              {isMac() ? "⌘F" : "Ctrl+F"}
            </kbd>
          </ToolbarButton>
          <SettingsMenu
            buildInfo={buildInfo}
            showMinimap={showMinimap}
            onShowMinimapChange={(show) => {
              storeShowMinimap(show);
              setShowMinimap(show);
            }}
            showAttributes={showAttributes}
            onShowAttributesChange={(show) => {
              storeShowAttributes(show);
              setShowAttributes(show);
            }}
            profileLabelCount={profileLabelCount}
            onProfileLabelCountChange={(count) => {
              storeProfileLabelCount(count);
              setProfileLabelCount(count);
            }}
          />
          <ToolbarSeparator />
          <ToolbarButton
            icon={<PanelRight />}
            disabled={!activeView}
            aria-label={sidebarVisible ? app.hideSidebar : app.showSidebar}
            aria-expanded={sidebarVisible}
            onClick={() =>
              activeProfilePane
                ? setProfilePane({
                    ...activeProfilePane,
                    sidebar: !sidebarVisible,
                  })
                : setSidebarOpen(!sidebarVisible)
            }
          />
        </div>
      </Toolbar>

      <main className="flex min-h-0 flex-1 flex-col">
        <ContentArea
          load={load}
          searchRef={searchRef}
          graphRef={graphRef}
          onOpen={open}
          sidebarOpen={sidebarOpen}
          setSidebarOpen={setSidebarOpen}
          profilePane={activeProfilePane}
          setProfilePane={setProfilePane}
          onScale={setZoom}
          onnxVersion={onnxVersion}
          showAttributes={showAttributes}
          showMinimap={showMinimap}
          profileLabelCount={profileLabelCount}
        />
      </main>

      <StatusBar
        left={<StatusLeft mode={mode} view={activeView} busy={busy} />}
        right={
          activeView === null ? null : (
            <span className="tabular-nums">
              {app.operatorCount(views.map((view) => view.stats.nodes))}
            </span>
          )
        }
      />
      <ModelDropOverlay
        state={modelDrop}
        onDismissError={dismissModelDropError}
      />
    </div>
  );
}

// 缩放读数更新不需要重新渲染图与侧栏。
const ContentArea = memo(function ContentArea({
  load,
  searchRef,
  graphRef,
  onOpen,
  onnxVersion,
  showAttributes,
  showMinimap,
  profileLabelCount,
  profilePane,
  setProfilePane,
  ...workspace
}: {
  load: ModelLoad;
  searchRef: React.RefObject<() => void>;
  graphRef: React.RefObject<NetronGraphHandle>;
  onOpen: (mode: ModelLoad["mode"]) => void;
  sidebarOpen: boolean;
  setSidebarOpen: (show: boolean) => void;
  onScale: (scale: number) => void;
  onnxVersion: string | null;
  showAttributes: boolean;
  showMinimap: boolean;
  profileLabelCount: number;
  profilePane: { request: number; sidebar: boolean } | null;
  setProfilePane: (pane: { request: number; sidebar: boolean } | null) => void;
}): JSX.Element {
  const messages = useMessages();
  const { app } = messages;
  if (load.status === "ready") {
    return load.mode === "single" ? (
      <SingleWorkspace
        {...workspace}
        searchRef={searchRef}
        key={load.request}
        graphRef={graphRef}
        view={load.data}
        onnxVersion={onnxVersion}
        showAttributes={showAttributes}
        showMinimap={showMinimap}
        profileLabelCount={profileLabelCount}
        perfMode={profilePane !== null}
        onModeChange={(show) =>
          setProfilePane(show ? { request: load.request, sidebar: true } : null)
        }
        perfSidebar={profilePane?.sidebar ?? true}
        setPerfSidebar={(sidebar) =>
          setProfilePane({ request: load.request, sidebar })
        }
      />
    ) : (
      <DiffWorkspace
        {...workspace}
        key={load.request}
        graphRef={graphRef}
        searchRef={searchRef}
        view={load.data}
        showAttributes={showAttributes}
        showMinimap={showMinimap}
      />
    );
  }
  if (load.status === "loading") return <Loading label={app.parsing} />;

  const empty =
    load.status === "error"
      ? {
          eyebrow: app.unreadable,
          title: app.openFailed,
          description: describeCommandError(load.error, messages),
          action: app.pickAgain,
        }
      : load.mode === "diff"
        ? {
            eyebrow: app.comparison,
            title: app.compareTitle,
            description: app.compareIntro,
            action: app.pickTwo,
          }
        : {
            eyebrow: app.viewer,
            title: app.welcomeTitle,
            description: app.welcomeIntro,
            action: app.openModel,
          };
  return (
    <EmptyState
      icon={
        load.status === "error" ? (
          <TriangleAlert className="text-danger" />
        ) : (
          <Workflow />
        )
      }
      eyebrow={empty.eyebrow}
      title={empty.title}
      description={empty.description}
      actions={
        <>
          <Button onClick={() => onOpen(load.mode)} className="rounded-md">
            <FolderOpen className="size-4" />
            {empty.action}
          </Button>
          {load.status === "idle" && load.mode === "single" && (
            <Button
              variant="outline"
              className="rounded-md"
              onClick={() => onOpen("diff")}
            >
              <Columns2 className="size-4" />
              {app.compareModels}
            </Button>
          )}
        </>
      }
      details={
        load.status === "idle" ? (
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Workflow className="size-3.5 text-primary" aria-hidden />
              {app.graphVisualization}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <GitCompareArrows className="size-3.5 text-primary" aria-hidden />
              {app.structuralDiff}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="size-3.5 text-primary" aria-hidden />
              {app.localAnalysis}
            </span>
          </div>
        ) : null
      }
    />
  );
});

/** 状态栏左侧内容：随模式与加载态变化。 */
function StatusLeft(props: {
  busy: boolean;
  mode: ModelLoad["mode"];
  view: GraphView | null;
}): JSX.Element {
  const { app } = useMessages();
  const { mode, view } = props;
  if (view === null) {
    return <span>{props.busy ? app.loading : app.ready}</span>;
  }
  if (mode === "diff") return <span>{app.comparison}</span>;
  const { file_name, ir_version, opsets } = view.meta;
  const standard = opsets.find((o) => !o.domain || o.domain === "ai.onnx");
  return (
    <>
      <span className="truncate font-medium text-foreground">{file_name}</span>
      <span className="shrink-0 border-l border-border pl-3">
        IR {ir_version}
      </span>
      {opsets.length > 0 && (
        <span
          className="shrink-0"
          title={opsets
            .map((o) => `${o.display_domain} v${o.version}`)
            .join("\n")}
        >
          {standard
            ? `Opset ${standard.version}`
            : app.opsetCount(opsets.length)}
        </span>
      )}
    </>
  );
}
