import { useMessages } from "@/lib/i18n";
import { FileUp, GitCompareArrows, TriangleAlert, X } from "lucide-react";

import { classifyModelDrop } from "@/lib/modelDrop";
import type { ModelDropState } from "@/lib/useModelLoader";

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function ModelDropOverlay({
  state,
  onDismissError,
}: {
  state: ModelDropState;
  onDismissError: () => void;
}): JSX.Element | null {
  const { drop } = useMessages();
  if (state.active) {
    const intent = classifyModelDrop(state.paths);
    const invalid = intent.kind === "invalid";
    const comparing = intent.kind === "diff";
    return (
      <div
        role={invalid ? "alert" : "status"}
        aria-live={invalid ? "assertive" : "polite"}
        className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-overlay/55 p-8 backdrop-blur-[2px]"
      >
        <div className="flex min-h-64 w-full max-w-xl flex-col items-center justify-center rounded-2xl border-2 border-dashed border-primary/70 bg-popover/95 px-8 py-10 text-center shadow-popover">
          <span
            className={
              "mb-5 flex size-14 items-center justify-center rounded-2xl " +
              (invalid
                ? "bg-danger-subtle text-danger"
                : "bg-primary-subtle text-primary")
            }
          >
            {invalid ? (
              <TriangleAlert className="size-7" aria-hidden />
            ) : comparing ? (
              <GitCompareArrows className="size-7" aria-hidden />
            ) : (
              <FileUp className="size-7" aria-hidden />
            )}
          </span>
          <h2 className="text-xl font-semibold tracking-tight">
            {invalid ? drop.invalid : comparing ? drop.compare : drop.open}
          </h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {invalid
              ? drop[intent.reason]
              : comparing
                ? drop.compareHint
                : drop.openHint}
          </p>
          {state.paths.length > 0 && (
            <div className="mt-5 flex max-w-full flex-wrap justify-center gap-2">
              {state.paths.slice(0, 3).map((path) => (
                <span
                  key={path}
                  title={path}
                  className="max-w-64 truncate rounded-md border border-border bg-card px-2.5 py-1 font-mono text-xs text-foreground"
                >
                  {fileName(path)}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (state.error) {
    return (
      <div
        role="alert"
        className="pointer-events-auto fixed bottom-9 left-1/2 z-[100] flex w-[min(32rem,calc(100%-2rem))] -translate-x-1/2 items-start gap-3 rounded-xl border border-danger/25 bg-popover px-4 py-3 text-sm shadow-popover"
      >
        <TriangleAlert
          className="mt-0.5 size-4 shrink-0 text-danger"
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{drop.openFailed}</p>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
            {drop[state.error]}
          </p>
        </div>
        <button
          type="button"
          aria-label={drop.dismiss}
          onClick={onDismissError}
          className="rounded-md p-1 text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    );
  }

  return null;
}
