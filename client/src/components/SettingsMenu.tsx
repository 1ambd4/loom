import { useEffect, useId, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Loader2,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { ToolbarButton } from "@/components/layout";
import { useAppUpdate, type AppUpdateController } from "@/hooks/useAppUpdate";
import { parseProfileLabelCount } from "@/lib/preferences";
import { cn } from "@/lib/utils";
import type { AppUpdateCheckResult, BuildInfo } from "@/types/loom";

interface SettingsMenuProps {
  buildInfo: BuildInfo | null;
  showAttributes: boolean;
  onShowAttributesChange: (show: boolean) => void;
  showMinimap: boolean;
  onShowMinimapChange: (show: boolean) => void;
  profileLabelCount: number;
  onProfileLabelCountChange: (count: number) => void;
}

/** 工具栏设置面板。切换立即生效，由 App 保存偏好并传给计算图。 */
export function SettingsMenu({
  buildInfo,
  showAttributes,
  onShowAttributesChange,
  showMinimap,
  onShowMinimapChange,
  profileLabelCount,
  onProfileLabelCountChange,
}: SettingsMenuProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"settings" | "about">("settings");
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const titleId = useId();
  const update = useAppUpdate(open && view === "about");

  function closeAndFocusTrigger(): void {
    setOpen(false);
    setView("settings");
    root.current
      ?.querySelector<HTMLButtonElement>("[data-settings-trigger]")
      ?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !root.current?.contains(target)) {
        setOpen(false);
        setView("settings");
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeAndFocusTrigger();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <ToolbarButton
        icon={<Settings />}
        aria-label="设置"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        active={open}
        data-settings-trigger=""
        onClick={() => {
          setOpen((current) => {
            if (current) setView("settings");
            return !current;
          });
        }}
      />
      {open && (
        <section
          id={panelId}
          role="dialog"
          aria-labelledby={titleId}
          className="absolute right-0 top-full z-[60] mt-2 w-80 rounded-xl border border-border bg-popover text-popover-foreground shadow-popover"
        >
          <header
            className={cn(
              "flex h-11 items-center justify-between border-b border-border py-2 pr-2",
              view === "about" ? "pl-1" : "pl-4",
            )}
          >
            <div className="flex min-w-0 items-center gap-1">
              {view === "about" && (
                <button
                  type="button"
                  aria-label="返回设置"
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setView("settings")}
                >
                  <ChevronLeft className="size-4" />
                </button>
              )}
              <h2 id={titleId} className="text-sm font-semibold">
                {view === "about" ? "关于" : "设置"}
              </h2>
            </div>
            <button
              type="button"
              aria-label="关闭设置"
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={closeAndFocusTrigger}
            >
              <X className="size-4" />
            </button>
          </header>
          {view === "about" ? (
            <div className="p-2">
              <div className="rounded-lg px-2 py-2.5">
                <p className="text-[11px] font-medium text-muted-foreground">
                  版本
                </p>
                <p className="mt-1 font-mono text-[13px] font-medium tabular-nums">
                  {formatBuildVersion(buildInfo)}
                </p>
              </div>
              <AboutUpdateSection update={update} />
            </div>
          ) : (
            <div className="p-2">
              <p className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                计算图
              </p>
              <PreferenceSwitch
                label="显示缩略图"
                description="在画布右下角显示全图导航，可点击或拖动快速定位。"
                checked={showMinimap}
                onChange={onShowMinimapChange}
              />
              <PreferenceSwitch
                label="显示 Attribute"
                description="在节点上显示算子属性。权重、常量标签和节点详情不受影响。"
                checked={showAttributes}
                onChange={onShowAttributesChange}
              />
              <div className="mt-2 border-t border-border pt-1">
                <p className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                  性能剖析
                </p>
                <ProfileLabelCountField
                  count={profileLabelCount}
                  onChange={onProfileLabelCountChange}
                />
              </div>
              <div className="mt-2 border-t border-border pt-1">
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-4 rounded-lg px-2 py-2.5 text-left text-[13px] font-medium transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setView("about")}
                >
                  <span>关于</span>
                  <ChevronRight
                    className="size-4 text-muted-foreground"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function AboutUpdateSection({
  update,
}: {
  update: AppUpdateController;
}): JSX.Element {
  const { result, checking, installing, progress, error, check, install } =
    update;
  const hasUpdate = result?.status === "available" && Boolean(result.version);
  const versionLabel = formatUpdateVersion(result?.version);

  return (
    <div className="mt-2 border-t border-border pt-1">
      <p className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
        更新
      </p>
      <div className="rounded-lg px-2 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[13px] font-medium">检查更新</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {updateSummary(result, checking, installing, progress)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {hasUpdate ? (
              <Button
                type="button"
                size="sm"
                disabled={installing}
                onClick={() => void install()}
              >
                {installing && (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                )}
                {installing ? "安装中" : "安装更新"}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={checking || installing}
              onClick={() => void check(true)}
            >
              {checking ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <RefreshCw className="size-3.5" aria-hidden />
              )}
              {checking ? "检查中" : "检查更新"}
            </Button>
          </div>
        </div>
        {hasUpdate && result?.version ? (
          <p className="mt-2 text-xs text-muted-foreground">
            最新版本：
            <span className="font-medium text-foreground">{versionLabel}</span>
            {result.date ? ` · ${result.date}` : ""}
          </p>
        ) : null}
        {hasUpdate && result?.body ? (
          <p className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap text-xs leading-5 text-muted-foreground">
            {result.body}
          </p>
        ) : null}
        {error ? (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-danger">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{error}</span>
          </p>
        ) : null}
        {installing && progress !== null ? (
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-inset-track"
            role="progressbar"
            aria-label="下载更新"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div
              className="h-full rounded-full bg-primary transition-[width]"
              style={{ width: `${progress}%` }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function formatUpdateVersion(version?: string | null): string {
  if (!version) return "";
  const trimmed = version.trim();
  if (!trimmed) return "";
  return trimmed.startsWith("v") || trimmed.startsWith("V")
    ? `v${trimmed.slice(1)}`
    : `v${trimmed}`;
}

function updateSummary(
  result: AppUpdateCheckResult | null,
  checking: boolean,
  installing: boolean,
  progress: number | null,
): string {
  if (installing) {
    return progress !== null && progress > 0
      ? `正在下载更新… ${progress}%`
      : "正在下载更新…";
  }
  if (checking) return "正在检查更新…";
  if (!result) return "检查是否有新版本发布。";
  switch (result.status) {
    case "available":
      return "发现新版本，可立即下载并安装。";
    case "upToDate":
      return "当前已是最新版本。";
    case "throttled":
      return "刚检查过更新，请稍后再试。";
    case "unsupported":
      return result.reason ?? "当前构建不支持应用内更新。";
    case "error":
      return result.reason ?? "检查更新失败。";
  }
}

/** 关于页展示的版本：`v<packageVersion> <commitHash>`。 */
export function formatBuildVersion(info: BuildInfo | null): string {
  if (info === null) return "—";
  const version = info.packageVersion.trim();
  const withPrefix =
    version.startsWith("v") || version.startsWith("V")
      ? `v${version.slice(1)}`
      : `v${version}`;
  const commit = info.commitHash.trim();
  return commit === "" || commit === "unknown"
    ? withPrefix
    : `${withPrefix} ${commit}`;
}

function PreferenceSwitch({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const labelId = useId();
  const descriptionId = useId();
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg px-2 py-2.5 transition-colors hover:bg-surface-hover">
      <div className="min-w-0">
        <p id={labelId} className="text-[13px] font-medium">
          {label}
        </p>
        <p
          id={descriptionId}
          className="mt-1 text-xs leading-5 text-muted-foreground"
        >
          {description}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover",
          checked ? "bg-switch-thumb-active" : "bg-switch-track",
        )}
        onClick={() => onChange(!checked)}
      >
        <span
          aria-hidden="true"
          className={cn(
            "block size-4 rounded-full bg-switch-thumb shadow-sm transition-transform",
            checked ? "translate-x-4" : "translate-x-0",
          )}
        />
      </button>
    </div>
  );
}

function ProfileLabelCountField({
  count,
  onChange,
}: {
  count: number;
  onChange: (count: number) => void;
}) {
  const inputId = useId();
  const descriptionId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg px-2 py-2.5 hover:bg-surface-hover">
      <div className="min-w-0">
        <label htmlFor={inputId} className="text-[13px] font-medium">
          耗时数字标注数量
        </label>
        <p
          id={descriptionId}
          className="mt-1 text-xs leading-5 text-muted-foreground"
        >
          按累计耗时标注前 N 个节点。填 0 只显示轮廓。
        </p>
      </div>
      <input
        id={inputId}
        type="number"
        min={0}
        step={1}
        aria-describedby={descriptionId}
        aria-invalid={draft !== null && draft !== "" ? true : undefined}
        className="h-7 w-[4.5rem] shrink-0 rounded-md border border-input bg-card px-2 text-xs tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={draft ?? count}
        onChange={(event) => {
          const value = event.currentTarget.value;
          const next = parseProfileLabelCount(value);
          setDraft(next === null ? value : null);
          if (next !== null && next !== count) onChange(next);
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </div>
  );
}
