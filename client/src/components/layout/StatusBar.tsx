import type React from "react";

import { cn } from "@/lib/utils";

export interface StatusBarProps {
  /** 左端内容（文件信息、图规模统计等） */
  left?: React.ReactNode;
  /** 右端内容（缩放比、坐标、耗时等） */
  right?: React.ReactNode;
}

/**
 * 底部状态条（高 28px）。
 *
 * 高度写死而不是自适应：状态条位于窗口最下沿，高度抖动会让上方图区跟着
 * 重排；28px 也是 text-xs 单行不裁切的舒适下限。
 */
export function StatusBar(props: StatusBarProps): JSX.Element {
  const { left, right } = props;
  return (
    <div
      className={cn(
        "flex h-7 shrink-0 items-center justify-between gap-4",
        "border-t border-border bg-card px-4",
        "text-xs text-muted-foreground",
      )}
    >
      {/* min-w-0 + overflow-hidden：长路径就地截断，而不是把右端挤出视口 */}
      <div className="flex min-w-0 items-center gap-3 overflow-hidden">
        {left}
      </div>
      <div className="flex shrink-0 items-center gap-4">{right}</div>
    </div>
  );
}
