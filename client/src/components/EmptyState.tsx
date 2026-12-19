import type React from "react";
import { Inbox } from "lucide-react";

import { cn } from "@/lib/utils";

export interface EmptyStateProps {
  /** 大图标；不传时使用默认的 Inbox，保证各页面空状态视觉一致 */
  icon?: React.ReactNode;
  /** 标题上方的小型语境标签。 */
  eyebrow?: string;
  title?: string;
  description?: React.ReactNode;
  /** 操作区（按钮/链接），居中排布在说明文字下方 */
  actions?: React.ReactNode;
  /** 主操作下方的补充信息，例如格式支持或隐私说明。 */
  details?: React.ReactNode;
  className?: string;
}

/**
 * 居中空状态。
 *
 * 图标的尺寸规范（h-10 w-10，颜色由 text-muted-foreground 决定）由容器用
 * `[&_svg]` 强制，而不是要求调用方给 lucide 元素逐个写 className —— 空状态
 * 出现在很多页面，尺寸一旦各处自定就会不一致。
 */
export function EmptyState(props: EmptyStateProps): JSX.Element {
  const { icon, eyebrow, title, description, actions, details, className } =
    props;

  return (
    <div
      className={cn(
        "empty-state-surface relative isolate flex h-full w-full items-center justify-center overflow-auto px-6 pb-16 pt-10 text-center",
        className,
      )}
    >
      <div className="relative z-10 flex w-full max-w-xl flex-col items-center">
        <div className="relative mb-7">
          <div
            aria-hidden="true"
            className="absolute -inset-3 rounded-[1.35rem] border border-primary/10 bg-primary/[0.025]"
          />
          <div
            aria-hidden="true"
            className="relative flex size-[76px] items-center justify-center rounded-2xl border border-border/90 bg-card text-primary shadow-card [&_svg]:size-9 [&_svg]:stroke-[1.6]"
          >
            {icon ?? <Inbox />}
          </div>
        </div>
        {eyebrow && (
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">
            {eyebrow}
          </p>
        )}
        {(title || description) && (
          <div className="space-y-2.5">
            {title && (
              <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em] text-foreground">
                {title}
              </h1>
            )}
            {description === undefined || description === null ? null : (
              <p className="mx-auto max-w-lg text-sm [overflow-wrap:anywhere] leading-6 text-muted-foreground">
                {description}
              </p>
            )}
          </div>
        )}
        {actions === undefined || actions === null ? null : (
          <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
            {actions}
          </div>
        )}
        {details === undefined || details === null ? null : (
          <div className="mt-6">{details}</div>
        )}
      </div>
    </div>
  );
}
