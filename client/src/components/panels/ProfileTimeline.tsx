import { useMessages } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDuration, type TraceEvent } from "@/lib/profiling";
import type { ProfileState } from "@/lib/useProfile";
import { cn } from "@/lib/utils";

const ticks = [0, 0.25, 0.5, 0.75, 1];
const maxVisible = 2000;
const minZoom = 1;
const maxZoom = 1024;
const dragThreshold = 3;
const wheelZoomPixel = 0.002;
const wheelZoomLine = 0.07;

interface TimelineWindow {
  offset: number;
  factor: number;
}

interface Props {
  profile: ProfileState;
  selectedId: string | null;
  onEvent: (id: number) => void;
}

export function ProfileTimeline(props: Props) {
  const { loaded, analysis, runId } = props.profile;
  if (!loaded || !analysis) return null;
  const run = runId === null ? undefined : analysis.runs[0];
  return (
    <TimelineChart
      key={loaded.name + ":" + (runId ?? "all")}
      {...props}
      run={run}
    />
  );
}

function TimelineChart({
  profile,
  selectedId,
  onEvent,
  run,
}: Props & { run?: TraceEvent }) {
  const { timeline, profile: copy } = useMessages();
  const data = profile.loaded!.data;
  const analysis = profile.analysis!;
  const showRuns = !run && data.runs.length > 0;
  const start = run?.ts ?? data.start;
  const span = Math.max(1, run?.dur ?? data.span);
  const [timelineWindow, setTimelineWindow] = useState<TimelineWindow>({
    offset: 0,
    factor: 1,
  });
  const windowRef = useRef(timelineWindow);
  const viewportRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const width = span / timelineWindow.factor;
  const startAt = start + timelineWindow.offset;
  const maxOffset = Math.max(0, span - width);
  const visible = useMemo(() => {
    const events = showRuns
      ? data.runs
      : run
        ? analysis.events
        : [...data.events, ...data.session].sort((a, b) => a.ts - b.ts);
    return events.filter(
      (event) => event.ts + event.dur >= startAt && event.ts <= startAt + width,
    );
  }, [analysis.events, data, run, showRuns, startAt, width]);
  const lanes = useMemo(() => {
    const groups = new Map<string, { end: number; events: TraceEvent[] }[]>();
    for (const event of visible.slice(0, maxVisible)) {
      const key =
        event.cat === "Session" && !showRuns
          ? "session"
          : (event.pid ?? "?") + " / " + (event.tid ?? "?");
      const rows = groups.get(key) ?? [];
      const row = rows.find((entry) => entry.end <= event.ts);
      if (row) {
        row.events.push(event);
        row.end = event.ts + event.dur;
      } else rows.push({ end: event.ts + event.dur, events: [event] });
      groups.set(key, rows);
    }
    return [...groups];
  }, [visible, showRuns]);
  const runNumbers = useMemo(
    () => new Map(data.runs.map((item, index) => [item.id, index + 1])),
    [data.runs],
  );

  function updateWindow(
    update: (current: TimelineWindow) => TimelineWindow,
  ): void {
    const next = update(windowRef.current);
    windowRef.current = next;
    setTimelineWindow(next);
  }

  function zoom(multiplier: number, anchor = 0.5): void {
    updateWindow((current) => {
      const currentWidth = span / current.factor;
      const factor = Math.max(
        minZoom,
        Math.min(maxZoom, current.factor * multiplier),
      );
      const nextWidth = span / factor;
      const offset = Math.max(
        0,
        Math.min(
          span - nextWidth,
          current.offset + (currentWidth - nextWidth) * anchor,
        ),
      );
      return { offset, factor };
    });
  }

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const interactionViewport: HTMLDivElement = viewport;
    const doc = viewport.ownerDocument;
    let drag: {
      pointerId: number;
      startX: number;
      offset: number;
      width: number;
      plotWidth: number;
      moved: boolean;
    } | null = null;
    let swallowNextClick = false;

    function plotRect(): DOMRect | null {
      const rect = plotRef.current?.getBoundingClientRect();
      return rect && rect.width > 0 ? rect : null;
    }

    function onWheel(event: WheelEvent): void {
      const rect = plotRect();
      if (
        !rect ||
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.deltaY === 0
      )
        return;

      let multiplier: number;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE)
        multiplier = Math.exp(-event.deltaY * wheelZoomLine);
      else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE)
        multiplier = Math.exp(-Math.sign(event.deltaY) * 0.2);
      else multiplier = Math.exp(-event.deltaY * wheelZoomPixel);
      if (!Number.isFinite(multiplier) || multiplier <= 0) return;

      const anchor = Math.max(
        0,
        Math.min(1, (event.clientX - rect.left) / rect.width),
      );
      zoom(multiplier, anchor);
      // The timeline owns a wheel gesture over its plot. Keep the surrounding
      // workspace from scrolling while its time window changes.
      event.preventDefault();
    }

    function onPointerDown(event: PointerEvent): void {
      const rect = plotRect();
      const current = windowRef.current;
      if (
        event.button !== 0 ||
        drag !== null ||
        current.factor <= minZoom ||
        !rect ||
        event.clientX < rect.left ||
        event.clientX > rect.right
      )
        return;
      swallowNextClick = false;
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        offset: current.offset,
        width: span / current.factor,
        plotWidth: rect.width,
        moved: false,
      };
    }

    function onPointerMove(event: PointerEvent): void {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const delta = event.clientX - drag.startX;
      if (!drag.moved) {
        if (Math.abs(delta) < dragThreshold) return;
        drag.moved = true;
        setDragging(true);
        try {
          interactionViewport.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture is best-effort (and absent in jsdom).
        }
      }
      const active = drag;
      const max = Math.max(0, span - active.width);
      const offset = Math.max(
        0,
        Math.min(
          max,
          active.offset - (delta / active.plotWidth) * active.width,
        ),
      );
      const next = { offset, factor: span / active.width };
      windowRef.current = next;
      setTimelineWindow(next);
      event.preventDefault();
    }

    function endDrag(event: PointerEvent): void {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const moved = drag.moved;
      drag = null;
      setDragging(false);
      try {
        interactionViewport.releasePointerCapture(event.pointerId);
      } catch {
        // The browser may already have released it.
      }
      swallowNextClick = moved;
    }

    function cancelDrag(event: PointerEvent): void {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag = null;
      swallowNextClick = false;
      setDragging(false);
    }

    function onClickCapture(event: MouseEvent): void {
      if (!swallowNextClick) return;
      swallowNextClick = false;
      event.preventDefault();
      event.stopPropagation();
    }

    viewport.addEventListener("wheel", onWheel, { passive: false });
    viewport.addEventListener("pointerdown", onPointerDown);
    doc.addEventListener("pointermove", onPointerMove);
    doc.addEventListener("pointerup", endDrag);
    viewport.addEventListener("pointercancel", cancelDrag);
    viewport.addEventListener("lostpointercapture", cancelDrag);
    viewport.addEventListener("click", onClickCapture, true);
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      viewport.removeEventListener("pointerdown", onPointerDown);
      doc.removeEventListener("pointermove", onPointerMove);
      doc.removeEventListener("pointerup", endDrag);
      viewport.removeEventListener("pointercancel", cancelDrag);
      viewport.removeEventListener("lostpointercapture", cancelDrag);
      viewport.removeEventListener("click", onClickCapture, true);
    };
  }, [span]);

  return (
    <section
      aria-label={timeline.title}
      className="flex h-[min(34%,15rem)] min-h-[7.5rem] shrink-0 flex-col border-t border-border bg-background"
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1">
        <h2 className="text-xs font-semibold">{timeline.title}</h2>
        <span className="mr-auto text-[11px] text-muted-foreground">
          {showRuns ? timeline.pickRun : timeline.pickEvent}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label={timeline.zoomOut}
          disabled={timelineWindow.factor === minZoom}
          onClick={() => zoom(0.5)}
        >
          <Minus className="size-3.5" aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label={timeline.zoomIn}
          disabled={timelineWindow.factor === maxZoom}
          onClick={() => zoom(2)}
        >
          <Plus className="size-3.5" aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label={timeline.reset}
          disabled={timelineWindow.factor === minZoom}
          onClick={() => updateWindow(() => ({ offset: 0, factor: minZoom }))}
        >
          <RotateCcw className="size-3.5" aria-hidden />
        </Button>
      </header>
      <div
        ref={viewportRef}
        role="group"
        aria-label={timeline.plot}
        className={cn(
          "min-h-0 flex-1 overflow-auto",
          dragging && "select-none",
        )}
      >
        <div className="sticky top-0 z-[3] flex border-b border-border bg-surface text-[10px] text-muted-foreground">
          <span className="w-28 shrink-0 px-2 py-1.5">
            {copy.processThread}
          </span>
          <div
            ref={plotRef}
            data-testid="timeline-axis"
            className={cn(
              "relative mr-3 flex-1",
              timelineWindow.factor > minZoom &&
                (dragging ? "cursor-grabbing" : "cursor-grab"),
            )}
          >
            {ticks.map((tick) => (
              <span
                key={tick}
                className="absolute top-1.5 whitespace-nowrap tabular-nums"
                style={{
                  left: tick * 100 + "%",
                  transform: "translateX(-" + tick * 100 + "%)",
                }}
              >
                {formatDuration(timelineWindow.offset + width * tick)}
              </span>
            ))}
          </div>
        </div>
        {lanes.map(([lane, rows]) => (
          <div key={lane} className="flex border-b border-border">
            <div
              className="w-28 shrink-0 truncate px-2 py-2 font-mono text-[10px] text-muted-foreground"
              title={lane === "session" ? timeline.session : lane}
            >
              {lane === "session" ? timeline.session : lane}
            </div>
            <div
              className={cn(
                "mr-3 min-w-0 flex-1 border-l border-border",
                timelineWindow.factor > minZoom &&
                  (dragging ? "cursor-grabbing" : "cursor-grab"),
              )}
            >
              {rows.map(({ events }, index) => (
                <div key={index} className="relative h-7 overflow-hidden">
                  {ticks.slice(1, -1).map((tick) => (
                    <span
                      key={tick}
                      className="pointer-events-none absolute h-full border-l border-border/70"
                      style={{ left: tick * 100 + "%" }}
                    />
                  ))}
                  {events.map((event) => {
                    const left = Math.max(
                      0,
                      ((event.ts - startAt) / width) * 100,
                    );
                    const right = Math.min(
                      100,
                      ((event.ts + event.dur - startAt) / width) * 100,
                    );
                    const name = showRuns
                      ? copy.run(runNumbers.get(event.id)!)
                      : event.name;
                    const selected =
                      profile.eventId === event.id ||
                      (selectedId !== null &&
                        analysis.nodeForEvent.get(event.id) === selectedId);
                    const label = name + " · " + formatDuration(event.dur);
                    return (
                      <button
                        key={event.id}
                        type="button"
                        title={
                          label +
                          " · " +
                          timeline.eventStart(formatDuration(event.ts - start))
                        }
                        aria-label={label}
                        onClick={() =>
                          showRuns
                            ? profile.selectRun(event.id)
                            : onEvent(event.id)
                        }
                        className={cn(
                          "absolute top-1 h-5 min-w-[2px] truncate rounded-sm text-left text-[10px] focus-visible:z-[2] focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring",
                          selected
                            ? "z-[1] bg-primary text-primary-foreground"
                            : showRuns
                              ? "bg-info/30 hover:bg-info/50"
                              : event.cat === "Node"
                                ? "bg-info/35 hover:bg-info/60"
                                : "bg-muted-foreground/25 hover:bg-muted-foreground/40",
                        )}
                        style={{
                          left: Math.min(left, 99.8) + "%",
                          width: Math.max(0, right - left) + "%",
                        }}
                      >
                        {right - left > 7 ? (
                          <span className="px-1">{name}</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        ))}
        {!visible.length && (
          <p className="p-3 text-xs text-muted-foreground">{timeline.empty}</p>
        )}
        {visible.length > maxVisible && (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {timeline.visibleLimit(maxVisible)}
          </p>
        )}
      </div>
      {timelineWindow.factor > minZoom && (
        <input
          type="range"
          aria-label={timeline.move}
          min={0}
          max={maxOffset}
          step="any"
          value={timelineWindow.offset}
          onChange={(event) =>
            updateWindow((current) => ({
              ...current,
              offset: Number(event.target.value),
            }))
          }
          className="mx-3 my-1 h-3 shrink-0 accent-primary"
        />
      )}
    </section>
  );
}
