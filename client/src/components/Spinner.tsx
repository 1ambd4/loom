import { cn } from "@/lib/utils";

export interface SpinnerProps {
  /** 读屏器播报的加载文案（例如「正在解析模型…」）；纯视觉场景可不传 */
  label?: string;
  className?: string;
}

/**
 * 极简 loading 指示器。
 *
 * 无障碍契约：
 * - 根节点 `role="status"` + `aria-busy` 让辅助技术把它当成「正在忙」的
 *   实时区域，`aria-live="polite"` 保证内容变化（不是常驻 DOM）也能被播报。
 * - `label` 只输出到视觉隐藏的文本节点里，肉眼看到的始终是转圈；图标本身
 *   `aria-hidden`，否则读屏器会念出一个没有语义的装饰节点。
 */
export function Spinner(props: SpinnerProps): JSX.Element {
  const { label, className } = props;

  return (
    <div
      role="status"
      aria-busy="true"
      aria-live="polite"
      className={cn(
        "inline-flex items-center gap-2 text-sm text-muted-foreground",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "inline-block h-4 w-4 shrink-0 animate-spin rounded-full",
          // border-2 画环形，t-transparent 留一个缺口让旋转可见；
          // 颜色随 `text-muted-foreground` 继承，调用方换色只需改文字色类。
          "border-2 border-current border-t-transparent",
        )}
      />
      {label === undefined || label === null ? null : (
        <span className="sr-only">{label}</span>
      )}
    </div>
  );
}
