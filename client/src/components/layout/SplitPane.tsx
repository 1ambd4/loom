import { useMessages } from "@/lib/i18n";
import type React from "react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

export interface SplitPaneProps {
  /** 主栏内容 */
  left: React.ReactNode;
  /** 次栏内容；为 null/undefined 时次栏与分隔条都不渲染，主栏占满 */
  right?: React.ReactNode | null;
  /** 次栏初始宽度（px），默认 320 */
  defaultRightWidth?: number;
  /** 收起时保留宽度和侧栏内部状态。 */
  collapsed?: boolean;
  /** 次栏最小宽度，默认 240 */
  minRightWidth?: number;
  /** 次栏最大宽度，默认 720 */
  maxRightWidth?: number;
  /**
   * 次栏所在的物理侧，默认 "right"。
   * 传 "left" 时主栏在右、次栏在左（双模型并排时用于把后接入的模型放左边）。
   */
  rightHandedPanel?: "right" | "left";
  className?: string;
}

/** 键盘调整步长（px）：一次方向键移动 16px，比鼠标拖拽更可控 */
const KEYBOARD_STEP = 16;

/** 拖拽时给 body 挂的类，保证指针移出分隔条后光标与选区仍然一致 */
const DRAG_BODY_CLASSES = ["cursor-col-resize", "select-none"] as const;

/**
 * 把宽度收敛到合法区间。
 *
 * `maxWidth < minWidth`（调用方传反）时以 `minWidth` 为准：宽度塌成 0 会让
 * 分隔条永远无法拖回来，是最难恢复的坏状态。
 */
function clampWidth(width: number, minWidth: number, maxWidth: number): number {
  if (maxWidth < minWidth) {
    return minWidth;
  }
  return Math.min(Math.max(width, minWidth), maxWidth);
}

interface DragState {
  pointerId: number;
  /** 指针按下时的横向坐标 */
  startX: number;
  /** 指针按下时的次栏宽度 */
  startWidth: number;
}

/**
 * 左右分栏容器，分隔条可拖拽 / 可聚焦。
 *
 * 契约：
 * - 宽度只存在组件 state 里（不落 localStorage），由调用方决定是否持久化。
 * - 拖拽期间对外部 DOM 的唯一副作用是 body 上的两个类，结束或卸载时移除；
 *   不用 CSS 变量或全局监听器，避免多个 SplitPane 并存时互相覆盖。
 * - 指针捕获失败（jsdom 等无 Pointer Capture 的环境）不影响计算：没有捕获时
 *   事件只会在分隔条上触发，宽度仍可通过键盘调整。
 */
export function SplitPane(props: SplitPaneProps): JSX.Element {
  const { graph } = useMessages();
  const {
    left,
    right,
    collapsed = false,
    defaultRightWidth = 320,
    minRightWidth = 240,
    maxRightWidth = 720,
    rightHandedPanel = "right",
    className,
  } = props;

  const [panelWidth, setPanelWidth] = useState(() =>
    clampWidth(defaultRightWidth, minRightWidth, maxRightWidth),
  );
  const [dragging, setDragging] = useState(false);
  // 拖拽的中间量放 ref：每次 pointermove 都 setState 会让整棵子树重渲染。
  const dragRef = useRef<DragState | null>(null);

  // min/max 变化时不回写 state，只在渲染时收敛：state 保持「用户最后一次
  // 意图」，区间再放宽时宽度能恢复，而不是被上次的边界永久截断。
  const width = clampWidth(panelWidth, minRightWidth, maxRightWidth);
  const hasSecondary = right !== null && right !== undefined;
  const placement = rightHandedPanel;

  // 拖拽期间全局禁止选中并保持列调整光标：指针移出分隔条后（body 仍收到
  // 事件时）视觉不能跳回默认光标。
  useEffect(() => {
    if (!dragging) {
      return;
    }
    const { body } = document;
    body.classList.add(...DRAG_BODY_CLASSES);
    return () => {
      body.classList.remove(...DRAG_BODY_CLASSES);
    };
  }, [dragging]);

  /**
   * 宽度相对指针位移的方向：次栏在右时，分隔条左移（delta < 0）变宽；
   * 次栏在左时，分隔条右移（delta > 0）变宽。
   */
  function widthFromDelta(startWidth: number, delta: number): number {
    const signed = placement === "right" ? -delta : delta;
    return clampWidth(startWidth + signed, minRightWidth, maxRightWidth);
  }

  /** 物理方向 → 宽度增量：ArrowLeft 让分隔条左移，次栏在右时变宽 */
  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>): void {
    // 只响应主键，避免右键/中键进入拖拽导致松手后状态卡死
    if (event.button !== 0 || dragRef.current) {
      return;
    }
    event.preventDefault();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: width,
    };
    setDragging(true);
    // jsdom 没有实现 Pointer Capture，存在性守卫后再用
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) {
      return;
    }
    // preventDefault：阻止拖拽期间触发的文本选择
    event.preventDefault();
    setPanelWidth(widthFromDelta(drag.startWidth, event.clientX - drag.startX));
  }

  function handlePointerEnd(event: React.PointerEvent<HTMLDivElement>): void {
    if (dragRef.current?.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    setDragging(false);
    const target = event.currentTarget;
    if (
      typeof target.hasPointerCapture === "function" &&
      target.hasPointerCapture(event.pointerId)
    ) {
      target.releasePointerCapture(event.pointerId);
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();
    // 方向键以「分隔条的物理移动方向」为准，符合用户看到的方向感
    const step = event.key === "ArrowLeft" ? -KEYBOARD_STEP : KEYBOARD_STEP;
    setPanelWidth(widthFromDelta(width, step));
  }

  const separator = (
    <div
      role="separator"
      aria-orientation="vertical"
      /* 次栏在左时，分隔条右侧才是次栏；aria-valuenow 始终报告次栏宽度 */
      aria-valuenow={Math.round(width)}
      aria-valuemin={minRightWidth}
      aria-valuemax={maxRightWidth}
      aria-label={graph.resizePanes}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onLostPointerCapture={handlePointerEnd}
      onKeyDown={handleKeyDown}
      className={cn(
        "relative z-10 -mx-0.5 w-[5px] shrink-0 cursor-col-resize touch-none transition-colors",
        "before:absolute before:inset-y-0 before:left-0.5 before:w-px before:bg-border",
        "hover:bg-primary/40 focus-visible:bg-primary/40",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        dragging && "bg-primary/40",
      )}
    />
  );

  const primaryPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {left}
    </div>
  );

  const secondaryPane = hasSecondary ? (
    <div
      className={cn(
        "flex h-full min-h-0 shrink-0 flex-col overflow-hidden",
        collapsed && "hidden",
      )}
      /* 宽度内联：区间随时可变，把它做成 tailwind 类会破坏 twMerge 的静态分析 */
      style={{ width }}
    >
      {right}
    </div>
  ) : null;

  return (
    <div className={cn("flex h-full min-h-0 w-full min-w-0", className)}>
      {placement === "left" ? secondaryPane : primaryPane}
      {hasSecondary && !collapsed && separator}
      {placement === "left" ? primaryPane : secondaryPane}
    </div>
  );
}
