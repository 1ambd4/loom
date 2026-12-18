import { useLanguage, useMessages } from "@/lib/i18n";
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
  const { profile: copy } = useMessages();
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
          aria-label={copy.scope}
          value={runId ?? "all"}
          onChange={(event) =>
            selectRun(
              event.target.value === "all" ? null : Number(event.target.value),
            )
          }
        >
          <option value="all">{copy.allRuns(loaded.data.runs.length)}</option>
          {loaded.data.runs.map((run, index) => (
            <option key={run.id} value={run.id}>
              {copy.run(index + 1)} · {formatDuration(run.dur)}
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
        {copy.timeline}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={importFile}
      >
        <FileUp className="size-3.5" aria-hidden />
        {busy ? copy.importing : copy.replace}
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
  const { profile: copy } = useMessages();
  const { loaded, analysis, busy, importFile } = profile;
  if (!loaded || !analysis)
    return (
      <section
        aria-label={copy.importRegion}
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
                  {copy.analysis}
                </p>
              </div>
            </div>

            <h2 className="mt-5 text-lg font-semibold leading-7 tracking-tight">
              {copy.mapTimings}
            </h2>

            <div className="mt-5 overflow-hidden rounded-xl border border-border/80 bg-card shadow-card">
              <ProfileFeature
                icon={<ListOrdered />}
                title={copy.ranking}
                description={copy.rankingHint}
              />
              <ProfileFeature
                icon={<Timer />}
                title={copy.callsAndTimeline}
                description={copy.callsAndTimelineHint}
              />
              <ProfileFeature
                icon={<LocateFixed />}
                title={copy.locate}
                description={copy.locateHint}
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
                    {copy.recordSource}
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
                {busy ? copy.importProgress : copy.import}
              </Button>
            </div>

            <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[10px] leading-4 text-muted-foreground">
              <ShieldCheck
                className="size-3.5 shrink-0 text-success"
                aria-hidden
              />
              {copy.localHint}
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

const pageSize = 50;

function ProfileResults({ profile, node, onSelect, onDeselect }: PanelProps) {
  const {
    language,
    messages: { profile: copy },
  } = useLanguage();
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
        note: copy[reason],
      })),
      ...data.other.map((event) => ({
        event,
        note: event.cat === "Session" ? copy.sessionEvent : copy.otherEvent,
      })),
      ...session.map((event) => ({ event, note: copy.sessionEvent })),
    ];
  }, [data.unlinked, data.other, document.session, runId, copy]);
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
      ? copy.meanInference
      : data.runs.length === 1
        ? copy.inferenceElapsed
        : copy.traceSpan;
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
          {picked && node ? copy.nodePerformance : copy.backToOverview}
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
      aria-label={copy.overview}
      className="flex min-h-0 flex-1 flex-col bg-background"
    >
      <div className="shrink-0 border-b border-border p-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <h2 className="font-semibold">{copy.runOverview}</h2>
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
            label={copy.operatorTime}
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
          {copy.linkedSummary(
            data.linkedCalls,
            kernelCount,
            data.hotspots.length,
          )}
        </p>
        {kernelCount > 0 && data.linkedCalls === 0 && (
          <p className="mt-2 text-[11px] leading-4 text-warning">
            {copy.noMatches}
          </p>
        )}
        {runId === null && document.runs.length > 0 && document.outside > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {copy.outsideRuns(document.outside)}
          </p>
        )}
        {document.ignored > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {copy.ignoredEvents(document.ignored)}
          </p>
        )}
      </div>
      <div
        className="flex shrink-0 gap-1 border-b border-border px-3 py-1.5"
        role="group"
        aria-label={copy.sidebarView}
      >
        {(
          [
            ["hotspots", copy.hotspots],
            ["events", copy.otherEvents],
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
              aria-label={copy.filter}
              placeholder={copy.filterHint}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setLimit(pageSize);
              }}
            />
            <select
              className={inputClass}
              aria-label={copy.sort}
              value={sort}
              onChange={(event) => {
                setSort(event.target.value as typeof sort);
                setLimit(pageSize);
              }}
            >
              <option value="total">{copy.sortTotal}</option>
              <option value="average">{copy.sortAverage}</option>
              <option value="calls">{copy.sortCalls}</option>
            </select>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="sticky top-0 z-[1] grid grid-cols-[minmax(0,1fr)_4.8rem_2.6rem] gap-2 border-y border-border bg-background px-3 py-1.5 text-[11px] text-muted-foreground">
              <span>{copy.operator}</span>
              <span className="text-right">
                {sort === "average" ? copy.averageTime : copy.totalTime}
              </span>
              <span className="text-right">{copy.calls}</span>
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
                    {entry.calls.length.toLocaleString(language)}
                  </span>
                </button>
              );
            })}
            {!hotspots.length && (
              <EmptyHint>
                {query ? copy.noFilterMatches : copy.noHotspots}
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
            {copy.otherEventsHint}
          </p>
          {listedEvents.slice(0, limit).map(({ event, note }) => (
            <EventRow
              key={event.id}
              event={event}
              note={note}
              onClick={() => selectEvent(event.id)}
            />
          ))}
          {!listedEvents.length && <EmptyHint>{copy.noOtherEvents}</EmptyHint>}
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
  const { profile: copy } = useMessages();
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
          {copy.noOperatorCalls}
        </p>
      ) : (
        <>
          {providers.length > 0 && (
            <p className="mt-2 text-[11px] text-info">
              {providers.join(" / ")}
            </p>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-border bg-surface p-3">
            <Metric
              label={copy.totalTime}
              value={formatDuration(stats.total)}
            />
            <Metric
              label={copy.shareOperatorTime}
              value={formatPercent(stats.total, total)}
            />
            <Metric
              label={copy.meanCall}
              value={formatDuration(stats.total / stats.calls.length)}
            />
            <Metric label={copy.longestCall} value={formatDuration(longest)} />
          </dl>
          <h3 className="mb-2 mt-4 text-xs font-semibold">
            {copy.callHistory(stats.calls.length)}
          </h3>
          <div className="overflow-hidden rounded-md border border-border">
            {stats.calls.slice(0, limit).map((event, index) => (
              <EventRow
                key={event.id}
                event={event}
                name={copy.call(index + 1)}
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
  const { profile: copy } = useMessages();
  return (
    <section className="px-4 pb-4">
      <h2 className="text-sm font-semibold">{copy.eventDetail}</h2>
      <p className="mt-2 font-mono text-xs leading-5">{event.name}</p>
      <dl className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-border bg-surface p-3">
        <Metric label={copy.duration} value={formatDuration(event.dur)} />
        <Metric
          label={copy.startOffset}
          value={formatDuration(event.ts - start)}
        />
        <Metric label={copy.category} value={event.cat || copy.uncategorized} />
        <Metric
          label={copy.processThread}
          value={(event.pid ?? "?") + " / " + (event.tid ?? "?")}
        />
      </dl>
      {Object.keys(event.args).length > 0 && (
        <>
          <h3 className="mt-4 text-xs font-semibold">{copy.rawArgs}</h3>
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
  const { profile: copy } = useMessages();
  return (
    <button
      type="button"
      className="w-full px-4 py-3 text-xs font-medium text-primary hover:bg-surface-hover"
      onClick={onClick}
    >
      {copy.more(rest)}
    </button>
  );
}
