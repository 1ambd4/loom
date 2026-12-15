import { useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  FileJson2,
  FileUp,
  ListOrdered,
  LocateFixed,
  ShieldCheck,
  Timer,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  formatDuration,
  formatPercent,
  stringArg,
  type NodeProfile,
  type TraceEvent,
  type UnlinkedReason,
} from "@/lib/profiling";
import type { ProfileState } from "@/lib/useProfile";
import { cn } from "@/lib/utils";
import type { RenderNode } from "@/types/loom";
export { ProfileTimeline } from "@/components/panels/ProfileTimeline";

const inputClass =
  "h-7 min-w-0 rounded-md border border-border bg-card px-2 text-xs text-foreground";

export function ProfileControls({
  profile,
  timeline,
  onToggleTimeline,
}: {
  profile: ProfileState;
  timeline: boolean;
  onToggleTimeline: () => void;
}) {
  const { loaded, runId, selectRun, busy, importFile } = profile;
  if (!loaded) return null;
  return (
    <div className="ml-auto flex min-w-0 items-center gap-2 pl-3">
      <span
        className="min-w-0 truncate text-xs text-muted-foreground"
        title={loaded.name}
      >
        {loaded.name}
      </span>
      {loaded.data.runs.length > 0 && (
        <select
          className={inputClass}
          aria-label="推理范围"
          value={runId ?? "all"}
          onChange={(event) =>
            selectRun(
              event.target.value === "all" ? null : Number(event.target.value),
            )
          }
        >
          <option value="all">全部推理 · {loaded.data.runs.length} 次</option>
          {loaded.data.runs.map((run, index) => (
            <option key={run.id} value={run.id}>
              推理 #{index + 1} · {formatDuration(run.dur)}
            </option>
          ))}
        </select>
      )}
      <Button
        type="button"
        variant={timeline ? "secondary" : "ghost"}
        size="sm"
        aria-pressed={timeline}
        onClick={onToggleTimeline}
      >
        <Timer className="size-3.5" aria-hidden />
        时间线
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={importFile}
      >
        <FileUp className="size-3.5" aria-hidden />
        {busy ? "导入中…" : "更换 Profile"}
      </Button>
    </div>
  );
}

interface PanelProps {
  profile: ProfileState;
  node: RenderNode | null;
  onSelect: (id: string) => void;
  onDeselect: () => void;
}

export function ProfilePanel({
  profile,
  node,
  onSelect,
  onDeselect,
}: PanelProps) {
  const { loaded, analysis, busy, importFile } = profile;
  if (!loaded || !analysis)
    return (
      <section
        aria-label="导入性能记录"
        aria-busy={busy}
        className="min-h-0 flex-1 overflow-y-auto bg-surface-sidebar px-4 py-5"
      >
        <div className="mx-auto flex min-h-full w-full max-w-sm items-center">
          <div className="w-full">
            <div className="flex items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary-subtle text-primary shadow-control">
                <Activity className="size-5" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">
                  ONNX Runtime
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  性能记录分析
                </p>
              </div>
            </div>

            <h2 className="mt-5 text-lg font-semibold leading-7 tracking-tight">
              把运行耗时映射到计算图
            </h2>

            <div className="mt-5 overflow-hidden rounded-xl border border-border/80 bg-card shadow-card">
              <ProfileFeature
                icon={<ListOrdered />}
                title="热点排名"
                description="按累计耗时找到瓶颈算子"
              />
              <ProfileFeature
                icon={<Timer />}
                title="调用与时间线"
                description="查看每次推理与内核事件"
              />
              <ProfileFeature
                icon={<LocateFixed />}
                title="图上定位"
                description="从排行跳转到对应计算节点"
              />
            </div>

            <div className="mt-4 rounded-xl border border-border/80 bg-card p-3 shadow-card">
              <div className="flex items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-muted text-muted-foreground">
                  <FileJson2 className="size-4" aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-medium">ORT Profile JSON</p>
                  <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                    需由当前模型的运行记录生成
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="action"
                className="mt-3 w-full rounded-lg"
                disabled={busy}
                onClick={importFile}
              >
                <FileUp className="size-4" aria-hidden />
                {busy ? "正在导入…" : "导入 Profile"}
              </Button>
            </div>

            <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[10px] leading-4 text-muted-foreground">
              <ShieldCheck
                className="size-3.5 shrink-0 text-success"
                aria-hidden
              />
              记录只在本机读取，模型文件保持不变
            </p>
          </div>
        </div>
      </section>
    );
  return (
    <ProfileResults
      key={loaded.name + ":" + (profile.runId ?? "all")}
      {...{ profile, node, onSelect, onDeselect }}
    />
  );
}

function ProfileFeature({
  icon,
  title,
  description,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-border/70 px-3 py-2.5 last:border-b-0">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-primary [&_svg]:size-3.5">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-xs font-medium">{title}</p>
        <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
          {description}
        </p>
      </div>
    </div>
  );
}

const matchReasons: Record<UnlinkedReason, string> = {
  missing: "图中没有同名算子",
  ambiguous: "名称对应多个算子",
  op_mismatch: "同名算子的类型不同",
};
const pageSize = 50;

function ProfileResults({ profile, node, onSelect, onDeselect }: PanelProps) {
  const { analysis, loaded, runId, eventId, selectEvent, nodes } = profile;
  const data = analysis!;
  const document = loaded!.data;
  const [sort, setSort] = useState<"total" | "average" | "calls">("total");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [section, setSection] = useState<"hotspots" | "events">("hotspots");
  const hotspots = useMemo(() => {
    const search = query.trim().toLowerCase();
    const list = data.hotspots.filter((entry) => {
      const item = nodes.get(entry.nodeId);
      return (
        !search ||
        [item?.detail.name, item?.detail.op_type, entry.nodeId].some((value) =>
          value?.toLowerCase().includes(search),
        )
      );
    });
    const key = (entry: NodeProfile) =>
      sort === "total"
        ? entry.total
        : sort === "average"
          ? entry.total / entry.calls.length
          : entry.calls.length;
    return sort === "total" ? list : list.sort((a, b) => key(b) - key(a));
  }, [data.hotspots, nodes, query, sort]);
  const listedEvents = useMemo(() => {
    const session =
      runId === null
        ? document.session.filter(
            (event) => event.name !== "SequentialExecutor::Execute",
          )
        : [];
    return [
      ...data.unlinked.map(({ event, reason }) => ({
        event,
        note: matchReasons[reason],
      })),
      ...data.other.map((event) => ({
        event,
        note: event.cat === "Session" ? "会话事件" : "非算子内核事件",
      })),
      ...session.map((event) => ({ event, note: "会话事件" })),
    ];
  }, [data.unlinked, data.other, document.session, runId]);
  const stats = node ? data.byNode.get(node.id) : undefined;
  const picked =
    eventId === null
      ? undefined
      : (stats?.calls.find((item) => item.id === eventId) ??
        data.events.find((item) => item.id === eventId) ??
        document.runs.find((item) => item.id === eventId) ??
        document.session.find((item) => item.id === eventId));
  const elapsed = data.runs.reduce((total, run) => total + run.dur, 0);
  const kernelCount = data.linkedCalls + data.unlinked.length;
  const clockTitle =
    data.runs.length > 1
      ? "平均单次推理"
      : data.runs.length === 1
        ? "推理经过时间"
        : "记录时间跨度";
  const clock = data.runs.length ? elapsed / data.runs.length : document.span;

  if (picked || node)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto bg-background [overflow-wrap:anywhere]">
        <button
          type="button"
          className="m-3 inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground"
          onClick={picked ? () => selectEvent(null) : onDeselect}
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          {picked && node ? "节点性能" : "返回性能概览"}
        </button>
        {picked ? (
          <EventDetail
            event={picked}
            start={data.runs.length === 1 ? data.runs[0]!.ts : document.start}
          />
        ) : (
          node && (
            <NodeDetail
              key={node.id}
              node={node}
              stats={stats}
              total={data.kernelTotal}
              start={data.runs.length === 1 ? data.runs[0]!.ts : document.start}
              onEvent={selectEvent}
            />
          )
        )}
      </div>
    );

  return (
    <section
      aria-label="性能概览"
      className="flex min-h-0 flex-1 flex-col bg-background"
    >
      <div className="shrink-0 border-b border-border p-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <h2 className="font-semibold">运行概览</h2>
          {data.providers.map((provider) => (
            <span
              key={provider}
              title={provider}
              className="rounded bg-info-subtle px-1.5 py-0.5 text-[10px] font-medium text-info"
            >
              {provider.replace(/ExecutionProvider$/, "")}
            </span>
          ))}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3">
          <Metric label={clockTitle} value={formatDuration(clock)} />
          <Metric
            label="算子事件耗时合计"
            value={formatDuration(data.kernelTotal)}
          />
        </dl>
        <div
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted"
          aria-hidden
        >
          <div
            className="h-full rounded-full bg-primary"
            style={{
              width:
                (kernelCount ? (data.linkedCalls / kernelCount) * 100 : 0) +
                "%",
            }}
          />
        </div>
        <p className="mt-2 text-[11px] leading-4 text-muted-foreground">
          关联 {data.linkedCalls.toLocaleString()} /{" "}
          {kernelCount.toLocaleString()} 次算子调用 ·{" "}
          {data.hotspots.length.toLocaleString()}{" "}
          个图节点。耗时合计可能包含重叠执行。
        </p>
        {kernelCount > 0 && data.linkedCalls === 0 && (
          <p className="mt-2 text-[11px] leading-4 text-warning">
            未能关联图节点，请核对这份记录是否来自当前优化图。
          </p>
        )}
        {runId === null && document.runs.length > 0 && document.outside > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {document.outside.toLocaleString()}{" "}
            个事件无法归入单次推理，已保留在全部范围。
          </p>
        )}
        {document.ignored > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            跳过 {document.ignored.toLocaleString()} 条没有完整耗时的记录。
          </p>
        )}
      </div>
      <div
        className="flex shrink-0 gap-1 border-b border-border px-3 py-1.5"
        role="group"
        aria-label="性能侧栏视图"
      >
        {(
          [
            ["hotspots", "热点"],
            ["events", "其他事件"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={section === id}
            onClick={() => {
              setSection(id);
              setLimit(pageSize);
            }}
            className={cn(
              "rounded px-2.5 py-1 text-xs",
              section === id
                ? "bg-surface-active font-medium"
                : "text-muted-foreground hover:bg-surface-hover",
            )}
          >
            {label}
            {id === "events" && listedEvents.length > 0
              ? " · " + listedEvents.length
              : ""}
          </button>
        ))}
      </div>
      {section === "hotspots" ? (
        <>
          <div className="flex shrink-0 gap-2 px-3 py-2">
            <input
              className={cn(inputClass, "flex-1")}
              aria-label="筛选热点"
              placeholder="筛选节点或算子类型"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setLimit(pageSize);
              }}
            />
            <select
              className={inputClass}
              aria-label="热点排序"
              value={sort}
              onChange={(event) => {
                setSort(event.target.value as typeof sort);
                setLimit(pageSize);
              }}
            >
              <option value="total">按累计耗时</option>
              <option value="average">按平均耗时</option>
              <option value="calls">按调用次数</option>
            </select>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="sticky top-0 z-[1] grid grid-cols-[minmax(0,1fr)_4.8rem_2.6rem] gap-2 border-y border-border bg-background px-3 py-1.5 text-[11px] text-muted-foreground">
              <span>算子</span>
              <span className="text-right">
                {sort === "average" ? "平均耗时" : "累计耗时"}
              </span>
              <span className="text-right">次数</span>
            </div>
            {hotspots.slice(0, limit).map((entry, index) => {
              const item = nodes.get(entry.nodeId);
              const name = item?.detail.name || entry.nodeId;
              return (
                <button
                  type="button"
                  key={entry.nodeId}
                  onClick={() => onSelect(entry.nodeId)}
                  className="grid w-full grid-cols-[minmax(0,1fr)_4.8rem_2.6rem] items-center gap-2 border-b border-border/70 px-3 py-2 text-left text-xs hover:bg-surface-hover"
                  title={name}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      {index + 1}. {name}
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                      {item?.detail.op_type}
                    </span>
                  </span>
                  <span className="text-right tabular-nums">
                    {formatDuration(
                      sort === "average"
                        ? entry.total / entry.calls.length
                        : entry.total,
                    )}
                    <span className="mt-0.5 block text-[10px] text-muted-foreground">
                      {formatPercent(entry.total, data.kernelTotal)}
                    </span>
                  </span>
                  <span className="text-right tabular-nums text-muted-foreground">
                    {entry.calls.length.toLocaleString()}
                  </span>
                </button>
              );
            })}
            {!hotspots.length && (
              <EmptyHint>
                {query
                  ? "没有符合筛选条件的节点。"
                  : "当前范围没有可关联的热点。"}
              </EmptyHint>
            )}
            {hotspots.length > limit && (
              <More
                onClick={() => setLimit(limit + pageSize)}
                rest={hotspots.length - limit}
              />
            )}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <p className="border-b border-border px-3 py-2 text-[11px] leading-4 text-muted-foreground">
            未关联的内核、会话与其他记录的事件。点击可查看原始参数。
          </p>
          {listedEvents.slice(0, limit).map(({ event, note }) => (
            <EventRow
              key={event.id}
              event={event}
              note={note}
              onClick={() => selectEvent(event.id)}
            />
          ))}
          {!listedEvents.length && (
            <EmptyHint>当前范围没有其他事件。</EmptyHint>
          )}
          {listedEvents.length > limit && (
            <More
              onClick={() => setLimit(limit + pageSize)}
              rest={listedEvents.length - limit}
            />
          )}
        </div>
      )}
    </section>
  );
}

function NodeDetail({
  node,
  stats,
  total,
  start,
  onEvent,
}: {
  node: RenderNode;
  stats?: NodeProfile;
  total: number;
  start: number;
  onEvent: (id: number) => void;
}) {
  const [limit, setLimit] = useState(pageSize);
  const longest =
    stats?.calls.reduce((max, call) => Math.max(max, call.dur), 0) ?? 0;
  const providers = stats
    ? [
        ...new Set(
          stats.calls
            .map((event) => stringArg(event, "provider"))
            .filter(Boolean),
        ),
      ]
    : [];
  return (
    <section className="px-4 pb-4">
      <h2 className="text-base font-semibold">
        {node.detail.op_type || node.label}
      </h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {node.detail.name || node.id}
      </p>
      {!stats ? (
        <p className="mt-4 text-xs text-muted-foreground">
          当前范围没有关联的算子调用。
        </p>
      ) : (
        <>
          {providers.length > 0 && (
            <p className="mt-2 text-[11px] text-info">
              {providers.join(" / ")}
            </p>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-border bg-surface p-3">
            <Metric label="累计耗时" value={formatDuration(stats.total)} />
            <Metric
              label="占算子耗时合计"
              value={formatPercent(stats.total, total)}
            />
            <Metric
              label="平均单次调用"
              value={formatDuration(stats.total / stats.calls.length)}
            />
            <Metric label="最长单次调用" value={formatDuration(longest)} />
          </dl>
          <h3 className="mb-2 mt-4 text-xs font-semibold">
            调用记录 · {stats.calls.length.toLocaleString()} 次
          </h3>
          <div className="overflow-hidden rounded-md border border-border">
            {stats.calls.slice(0, limit).map((event, index) => (
              <EventRow
                key={event.id}
                event={event}
                name={"调用 #" + (index + 1)}
                note={"+" + formatDuration(event.ts - start)}
                onClick={() => onEvent(event.id)}
              />
            ))}
          </div>
          {stats.calls.length > limit && (
            <More
              onClick={() => setLimit(limit + pageSize)}
              rest={stats.calls.length - limit}
            />
          )}
        </>
      )}
    </section>
  );
}

function EventDetail({ event, start }: { event: TraceEvent; start: number }) {
  return (
    <section className="px-4 pb-4">
      <h2 className="text-sm font-semibold">事件详情</h2>
      <p className="mt-2 font-mono text-xs leading-5">{event.name}</p>
      <dl className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-border bg-surface p-3">
        <Metric label="耗时" value={formatDuration(event.dur)} />
        <Metric label="开始偏移" value={formatDuration(event.ts - start)} />
        <Metric label="类别" value={event.cat || "未分类"} />
        <Metric
          label="进程 / 线程"
          value={(event.pid ?? "?") + " / " + (event.tid ?? "?")}
        />
      </dl>
      {Object.keys(event.args).length > 0 && (
        <>
          <h3 className="mt-4 text-xs font-semibold">原始参数</h3>
          <dl className="mt-2 divide-y divide-border text-[11px]">
            {Object.entries(event.args).map(([key, value]) => (
              <div key={key} className="py-2">
                <dt className="font-mono text-muted-foreground">{key}</dt>
                <dd className="mt-0.5 whitespace-pre-wrap font-mono">
                  {typeof value === "string"
                    ? value || "—"
                    : JSON.stringify(value)}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  );
}

function EventRow({
  event,
  name = event.name,
  note,
  onClick,
}: {
  event: TraceEvent;
  name?: string;
  note: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="flex w-full items-center justify-between gap-2 border-b border-border/70 px-3 py-2 text-left text-xs last:border-b-0 hover:bg-surface-hover"
      onClick={onClick}
      title={event.name}
    >
      <span className="min-w-0">
        <span className="block truncate">{name}</span>
        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
          {note}
        </span>
      </span>
      <span className="shrink-0 tabular-nums">{formatDuration(event.dur)}</span>
    </button>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function EmptyHint({ children }: { children: string }) {
  return (
    <p className="px-4 py-6 text-center text-xs text-muted-foreground">
      {children}
    </p>
  );
}

function More({ onClick, rest }: { onClick: () => void; rest: number }) {
  return (
    <button
      type="button"
      className="w-full px-4 py-3 text-xs font-medium text-primary hover:bg-surface-hover"
      onClick={onClick}
    >
      显示更多（还有 {rest.toLocaleString()} 项）
    </button>
  );
}
