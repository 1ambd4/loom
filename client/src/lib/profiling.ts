import type { GraphView } from "@/types/loom";

/** ORT/Chrome trace timestamps and durations are in microseconds. */
export interface TraceEvent {
  id: number;
  name: string;
  cat: string;
  pid: number | string | null;
  tid: number | string | null;
  ts: number;
  dur: number;
  args: Record<string, unknown>;
}

export interface ProfileDocument {
  events: TraceEvent[];
  runs: TraceEvent[];
  session: TraceEvent[];
  byRun: Map<number, TraceEvent[]>;
  outside: number;
  ignored: number;
  start: number;
  span: number;
}

export interface NodeProfile {
  nodeId: string;
  calls: TraceEvent[];
  total: number;
}

export type UnlinkedReason = "missing" | "ambiguous" | "op_mismatch";
type Match = { nodeId: string } | { reason: UnlinkedReason };

export interface RunProfile {
  runs: TraceEvent[];
  events: TraceEvent[];
  byNode: Map<string, NodeProfile>;
  hotspots: NodeProfile[];
  unlinked: { event: TraceEvent; reason: UnlinkedReason }[];
  other: TraceEvent[];
  nodeForEvent: Map<number, string>;
  kernelTotal: number;
  linkedCalls: number;
  providers: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function traceId(value: unknown): TraceEvent["pid"] {
  return typeof value === "number" || typeof value === "string" ? value : null;
}

type ProfileErrorReason = "invalidJson" | "invalidTrace" | "noTimedEvents";

export class ProfileError extends Error {
  constructor(readonly reason: ProfileErrorReason) {
    super(reason);
  }
}

export function parseProfile(text: string): ProfileDocument {
  let root: unknown;
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new ProfileError("invalidJson");
  }
  const raw = Array.isArray(root)
    ? root
    : isRecord(root) && Array.isArray(root.traceEvents)
      ? root.traceEvents
      : null;
  if (!raw) throw new ProfileError("invalidTrace");

  const events: TraceEvent[] = [];
  const runs: TraceEvent[] = [];
  const session: TraceEvent[] = [];
  let start = Infinity;
  let end = -Infinity;
  for (const [id, item] of raw.entries()) {
    if (
      !isRecord(item) ||
      item.ph !== "X" ||
      typeof item.name !== "string" ||
      typeof item.ts !== "number" ||
      typeof item.dur !== "number" ||
      !Number.isFinite(item.ts) ||
      !Number.isFinite(item.dur) ||
      !Number.isFinite(item.ts + item.dur) ||
      item.dur < 0
    )
      continue;
    const event: TraceEvent = {
      id,
      name: item.name,
      cat: typeof item.cat === "string" ? item.cat : "",
      pid: traceId(item.pid),
      tid: traceId(item.tid),
      ts: item.ts,
      dur: item.dur,
      args: isRecord(item.args) ? item.args : {},
    };
    start = Math.min(start, event.ts);
    end = Math.max(end, event.ts + event.dur);
    if (event.cat === "Session" && event.name === "model_run") runs.push(event);
    else if (event.cat === "Session") session.push(event);
    else events.push(event);
  }
  if (start === Infinity) throw new ProfileError("noTimedEvents");
  const byStart = (a: TraceEvent, b: TraceEvent) =>
    a.ts - b.ts || b.dur - a.dur || a.id - b.id;
  runs.sort(byStart);
  events.sort(byStart);
  session.sort(byStart);
  const byRun = new Map(runs.map((run) => [run.id, [] as TraceEvent[]]));
  const active = new Set<TraceEvent>();
  let next = 0;
  let outside = 0;
  const executor = session.filter(
    (event) => event.name === "SequentialExecutor::Execute",
  );
  for (const event of [...events, ...executor].sort(byStart)) {
    while (next < runs.length && runs[next]!.ts <= event.ts)
      active.add(runs[next++]!);
    let chosen: TraceEvent | undefined;
    let sameThread = false;
    let ambiguous = false;
    for (const run of active) {
      if (run.ts + run.dur < event.ts) {
        active.delete(run);
        continue;
      }
      if (run.pid !== event.pid || run.ts + run.dur < event.ts + event.dur)
        continue;
      const thread = run.tid !== null && run.tid === event.tid;
      if (!chosen || (thread && !sameThread)) {
        chosen = run;
        sameThread = thread;
        ambiguous = false;
      } else if (thread === sameThread) ambiguous = true;
    }
    if (chosen && !ambiguous) byRun.get(chosen.id)!.push(event);
    else if (event.cat !== "Session") outside++;
  }
  return {
    events,
    runs,
    session,
    byRun,
    outside,
    ignored: raw.length - events.length - runs.length - session.length,
    start,
    span: end - start,
  };
}

function kernelName(event: TraceEvent): string | null {
  return event.cat === "Node" && event.name.endsWith("_kernel_time")
    ? event.name.slice(0, -"_kernel_time".length)
    : null;
}

export function createProfileMatcher(
  nodes: GraphView["nodes"],
): (event: TraceEvent, name: string) => Match {
  const names = new Map<string, GraphView["nodes"]>();
  for (const node of nodes) {
    if (node.kind !== "operator" || !node.detail.name) continue;
    const group = names.get(node.detail.name);
    if (group) group.push(node);
    else names.set(node.detail.name, [node]);
  }
  return (event, name) => {
    // ORT node_index describes its in-memory graph; it is not the ONNX node order.
    const candidates = names.get(name);
    if (!candidates) return { reason: "missing" };
    const op = stringArg(event, "op_name");
    const matches = op
      ? candidates.filter((node) => node.detail.op_type === op)
      : candidates;
    if (matches.length > 1) return { reason: "ambiguous" };
    if (!matches[0]) return { reason: "op_mismatch" };
    return { nodeId: matches[0].id };
  };
}

export function stringArg(event: TraceEvent, key: string): string {
  const value = event.args[key];
  return typeof value === "string" ? value : "";
}

export function analyzeProfile(
  document: ProfileDocument,
  match: ReturnType<typeof createProfileMatcher>,
  runId: number | null,
): RunProfile {
  const runs =
    runId === null
      ? document.runs
      : document.runs.filter((run) => run.id === runId);
  const events =
    runId === null ? document.events : (document.byRun.get(runId) ?? []);
  const byNode = new Map<string, NodeProfile>();
  const unlinked: RunProfile["unlinked"] = [];
  const other: TraceEvent[] = [];
  const nodeForEvent = new Map<number, string>();
  const providers = new Set<string>();
  let kernelTotal = 0;
  for (const event of events) {
    const name = kernelName(event);
    if (name === null) {
      other.push(event);
      continue;
    }
    const provider = stringArg(event, "provider");
    if (provider) providers.add(provider);
    kernelTotal += event.dur;
    const result = match(event, name);
    if ("reason" in result) {
      unlinked.push({ event, reason: result.reason });
      continue;
    }
    const { nodeId } = result;
    const stats = byNode.get(nodeId) ?? { nodeId, calls: [], total: 0 };
    stats.total += event.dur;
    stats.calls.push(event);
    byNode.set(nodeId, stats);
    nodeForEvent.set(event.id, nodeId);
  }
  return {
    runs,
    events,
    byNode,
    nodeForEvent,
    other,
    unlinked,
    kernelTotal,
    linkedCalls: nodeForEvent.size,
    hotspots: [...byNode.values()].sort(
      (a, b) => b.total - a.total || a.nodeId.localeCompare(b.nodeId),
    ),
    providers: [...providers].sort(),
  };
}

const decimals = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
export function formatDuration(us: number): string {
  if (Math.abs(us) < 1_000) return decimals.format(us) + " µs";
  if (Math.abs(us) < 1_000_000) return decimals.format(us / 1_000) + " ms";
  return decimals.format(us / 1_000_000) + " s";
}

export function formatPercent(part: number, total: number): string {
  if (total <= 0) return "—";
  const percent = (part * 100) / total;
  return percent > 0 && percent < 0.1
    ? "<0.1%"
    : decimals.format(percent) + "%";
}
