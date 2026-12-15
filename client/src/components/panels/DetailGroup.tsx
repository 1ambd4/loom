import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** 原生折叠区，节点侧栏的标题与内容分组共用左右边距。 */
export function DetailGroup(props: {
  title: string;
  variant?: "plain" | "inspector";
  count?: number;
  initiallyOpen?: boolean;
  /** Small, dimmed context shown after the title. */
  subtitle?: string;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  const { title, subtitle, count, children, className } = props;
  const inspector = props.variant === "inspector";
  return (
    <details
      open={props.initiallyOpen}
      className={cn(
        "group/section",
        inspector ? "px-4" : "border-b border-border last:border-b-0",
        className,
      )}
    >
      <summary
        className={cn(
          "flex cursor-pointer select-none list-none items-center gap-2 text-[13px] font-semibold hover:bg-surface-hover [&::-webkit-details-marker]:hidden",
          inspector ? "-mx-1.5 rounded-sm px-1.5 py-2.5" : "px-4 py-3",
        )}
      >
        {title}
        {subtitle && (
          <span className="truncate text-[11px] font-normal text-muted-foreground opacity-70">
            {subtitle}
          </span>
        )}
        {count !== undefined && (
          <span className="text-xs font-normal tabular-nums text-muted-foreground opacity-70">
            {count}
          </span>
        )}
        <ChevronRight className="ml-auto size-3.5 text-muted-foreground group-open/section:rotate-90" />
      </summary>
      <div className={inspector ? "pb-1.5" : "px-4 pb-4"}>{children}</div>
    </details>
  );
}
