import type React from "react";

import { Button } from "@/components/ui/button";
import type { ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ToolbarProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * 横向工具栏容器。
 *
 * 高度固定 h-12（48px）而不是用 padding 撑开：标题栏、工具栏、状态条都是
 * 外壳的一部分，高度必须可预测，否则图区在窗口缩放时会跳动。
 */
export function Toolbar(props: ToolbarProps): JSX.Element {
  const { children, className } = props;
  return (
    <div
      role="toolbar"
      className={cn(
        "grid h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 border-b border-border bg-card px-3",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * 工具栏内的分组竖线。
 *
 * 纯视觉分隔，不带交互语义：`aria-hidden` 让读屏器跳过，否则会被当成一个
 * 空的分隔符控件读出来。
 */
export function ToolbarSeparator(): JSX.Element {
  return (
    <div aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />
  );
}

export interface ToolbarButtonProps extends ButtonProps {
  /** 当前是否处于激活态（例如切换了某个模式的按钮） */
  active?: boolean;
  /** 前置图标；lucide 图标直接传裸元素即可，尺寸由组件统一规范到 16px */
  icon?: React.ReactNode;
}

export function ToolbarButton(props: ToolbarButtonProps): JSX.Element {
  const {
    active = false,
    icon,
    children,
    className,
    variant = "ghost",
    size = "sm",
    ...rest
  } = props;

  return (
    <Button
      title={rest["aria-label"]}
      {...rest}
      variant={variant}
      size={size}
      /* 供样式/测试选择器使用，避免为了「激活」再包一层 wrapper */
      data-active={active || undefined}
      className={cn(
        "shrink-0 rounded-md",
        !children && "size-8 p-0",
        active &&
          "bg-muted text-foreground hover:bg-surface-hover hover:text-foreground",
        className,
      )}
    >
      {icon === undefined || icon === null ? null : (
        <span className="flex shrink-0 items-center [&_svg]:size-4 [&_svg]:shrink-0">
          {icon}
        </span>
      )}
      {children}
    </Button>
  );
}
