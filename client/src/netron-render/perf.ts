/**
 * Lightweight phase timing for the render pipeline.
 *
 * Why this exists: "打开大模型很卡" is a load-time complaint, and the pipeline has
 * four phases (build → measure → layout → update) whose costs differ by orders of
 * magnitude between a 3-node model and a 1400-node one. Optimising without
 * numbers is guesswork — and in a WebKit webview there is no convenient profiler.
 *
 * Deliberately tiny and dependency-free: one array of spans per render, kept in
 * module scope so the self-check harness can read it after the app settles. It is
 * always on; the cost is a couple of `performance.now()` calls per phase, far
 * below the noise floor of the work being measured.
 */

/** One finished pipeline phase. */
export interface PerfSpan {
  /** Phase name, e.g. `"build"`, `"measure"`, `"layout"`, `"update"`. */
  name: string;
  /** Wall-clock duration in milliseconds. */
  ms: number;
  /** Optional extra facts (node counts, scale, ...) for interpreting `ms`. */
  meta?: Record<string, number>;
  /** Which `resetSpans()` epoch this span belongs to; groups interleaved renders. */
  epoch?: number;
}

/** Accumulated spans of the most recent render (one per graph handle). */
let last: PerfSpan[] = [];

/**
 * Monotonic counter of `resetSpans()` calls.
 *
 * Every span is stamped with the epoch it belongs to. Without it, two render
 * pipelines that interleave (React StrictMode mounts an effect, tears it down and
 * mounts it again; the first pipeline keeps running against a detached host) are
 * indistinguishable in the span list — you see `build, fonts, measure` twice and
 * cannot tell whether one render measured twice or two renders each measured once.
 */
let epoch = 0;

/** Record a finished span. */
export function recordSpan(name: string, ms: number, meta?: Record<string, number>): void {
  const stamped: PerfSpan = { name, ms, epoch };
  if (meta) stamped.meta = meta;
  last.push(stamped);
}

/** Current epoch, for callers that record spans outside `timeSpan()`. */
export function currentEpoch(): number {
  return epoch;
}

/**
 * Time `fn` and record the result under `name`.
 *
 * Errors propagate unchanged: this must never change behaviour, only observe it.
 */
export async function timeSpan<T>(
  name: string,
  fn: () => Promise<T> | T,
  meta?: () => Record<string, number> | undefined,
): Promise<T> {
  // Read the epoch on ENTRY, not when recording: a render pipeline that is torn
  // down mid-flight keeps running against a detached host, so its spans are only
  // attributable if we remember which epoch it started in.
  const startedEpoch = epoch;
  const started = performance.now();
  try {
    return await fn();
  } finally {
    const extra = meta?.();
    const stamped: PerfSpan = { name, ms: performance.now() - started, epoch: startedEpoch };
    if (extra) stamped.meta = extra;
    last.push(stamped);
  }
}

/** Start a new render's span list; call once per graph build. */
export function resetSpans(): void {
  last = [];
  epoch += 1;
}

/** Snapshot of the current render's spans (copy — callers may keep it). */
export function spans(): PerfSpan[] {
  return last.map((span) => (span.meta ? { ...span, meta: { ...span.meta } } : { ...span }));
}

/**
 * Publish the spans on `window.__loomPerf`.
 *
 * The self-check harness reads this to attach real timings to its report; a
 * developer can also read it from the devtools console.
 */
export function publishSpans(): void {
  (window as Window & { __loomPerf?: unknown }).__loomPerf = {
    spans: spans(),
    epoch,
    // Total is what the user actually waits for between "file picked" and
    // "graph visible" as far as the renderer is concerned.
    total: last.reduce((sum, span) => sum + span.ms, 0),
  };
}
