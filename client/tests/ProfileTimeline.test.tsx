import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ProfileTimeline } from "@/components/panels/ProfileTimeline";
import type { ProfileDocument, RunProfile, TraceEvent } from "@/lib/profiling";
import type { ProfileState } from "@/lib/useProfile";

const event: TraceEvent = {
  id: 1,
  name: "Conv_kernel_time",
  cat: "Node",
  pid: 10,
  tid: 20,
  ts: 100,
  dur: 100,
  args: {},
};

function profile(): ProfileState {
  const data: ProfileDocument = {
    events: [event],
    runs: [],
    session: [],
    byRun: new Map(),
    outside: 0,
    ignored: 0,
    start: 0,
    span: 1_000,
  };
  const analysis: RunProfile = {
    runs: [],
    events: [event],
    byNode: new Map(),
    hotspots: [],
    unlinked: [],
    other: [],
    nodeForEvent: new Map(),
    kernelTotal: event.dur,
    linkedCalls: 0,
    providers: [],
  };
  return {
    loaded: { name: "profile.json", data },
    analysis,
    runId: null,
    eventId: null,
    selectEvent: vi.fn(),
    busy: false,
    error: null,
    importFile: vi.fn(),
    marks: new Map(),
    nodes: new Map(),
    selectRun: vi.fn(),
  };
}

function rect(left = 100, width = 800): DOMRect {
  return {
    x: left,
    y: 0,
    left,
    top: 0,
    right: left + width,
    bottom: 100,
    width,
    height: 100,
    toJSON: () => ({}),
  } as DOMRect;
}

function wheel(deltaY: number, clientX: number): WheelEvent {
  return new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    clientX,
    deltaY,
  });
}

function pointer(type: string, clientX: number, pointerId = 1): MouseEvent {
  const result = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
  });
  Object.defineProperty(result, "pointerId", { value: pointerId });
  return result;
}

function setup(onEvent = vi.fn()): {
  viewport: HTMLElement;
  axis: HTMLElement;
} {
  render(
    <ProfileTimeline profile={profile()} selectedId={null} onEvent={onEvent} />,
  );
  const viewport = screen.getByRole("group", { name: "时间线交互区域" });
  const axis = screen.getByTestId("timeline-axis");
  axis.getBoundingClientRect = () => rect();
  return { viewport, axis };
}

describe("ProfileTimeline pointer interaction", () => {
  it("zooms around the pointer with an ordinary wheel gesture", () => {
    const { viewport } = setup();
    const zoom = wheel(-100, 700); // 75% across the 100..900 plot.

    act(() => viewport.dispatchEvent(zoom));

    expect(zoom.defaultPrevented).toBe(true);
    const slider = screen.getByRole("slider", { name: "移动时间窗口" });
    const offset = Number((slider as HTMLInputElement).value);
    const max = Number(slider.getAttribute("max"));
    // From the full range, a pointer-anchored zoom places the offset at the
    // same fraction of the newly hidden duration.
    expect(offset / max).toBeCloseTo(0.75, 6);

    act(() => viewport.dispatchEvent(wheel(50, 700)));
    expect(Number(slider.getAttribute("max"))).toBeLessThan(max);
  });

  it("left-drag pans horizontally and clamps at the time bounds", () => {
    const { viewport } = setup();
    act(() => viewport.dispatchEvent(wheel(-400, 500)));
    const slider = screen.getByRole("slider", { name: "移动时间窗口" });
    const middle = Number((slider as HTMLInputElement).value);

    act(() => {
      viewport.dispatchEvent(pointer("pointerdown", 500));
      document.dispatchEvent(pointer("pointermove", 400));
      document.dispatchEvent(pointer("pointerup", 400));
    });
    expect(Number((slider as HTMLInputElement).value)).toBeGreaterThan(middle);

    act(() => {
      viewport.dispatchEvent(pointer("pointerdown", 400, 2));
      document.dispatchEvent(pointer("pointermove", 2_000, 2));
      document.dispatchEvent(pointer("pointerup", 2_000, 2));
    });
    expect(Number((slider as HTMLInputElement).value)).toBe(0);
  });

  it("keeps clicks working but does not select an event after a drag", () => {
    const onEvent = vi.fn();
    const { viewport } = setup(onEvent);
    const eventButton = screen.getByRole("button", {
      name: "Conv_kernel_time · 100 µs",
    });

    fireEvent.click(eventButton);
    expect(onEvent).toHaveBeenCalledWith(1);
    onEvent.mockClear();

    act(() => viewport.dispatchEvent(wheel(-400, 220)));
    expect(eventButton.isConnected).toBe(true);
    act(() => {
      eventButton.dispatchEvent(pointer("pointerdown", 220));
      document.dispatchEvent(pointer("pointermove", 170));
      document.dispatchEvent(pointer("pointerup", 170));
      eventButton.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    expect(onEvent).not.toHaveBeenCalled();
  });
});
