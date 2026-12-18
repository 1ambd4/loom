import { useRef, useState, type Key, type ReactNode } from "react";
import { useMessages } from "@/lib/i18n";

const PAGE_SIZE = 50;

/** Variable-height rows stay in normal document flow; only a page is mounted. */
export function PagedList<T>({
  items,
  rowKey,
  render,
  className,
  label,
}: {
  items: readonly T[];
  rowKey: (item: T) => Key;
  render: (item: T) => ReactNode;
  className?: string;
  label?: string;
}) {
  const { diff, graph } = useMessages();
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1);
  const current = Math.min(page, last);
  const start = current * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, items.length);
  const controls = useRef<HTMLDivElement>(null);
  function move(next: number) {
    setPage(next);
    // The clicked button can become disabled at a boundary; keep focus here.
    controls.current?.focus({ preventScroll: true });
  }
  if (!items.length) return null;
  return (
    <>
      {last > 0 && (
        <div
          ref={controls}
          tabIndex={-1}
          role="group"
          aria-label={label}
          className="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-muted-foreground"
        >
          <button
            type="button"
            className="rounded px-1 py-0.5 hover:text-foreground disabled:opacity-40"
            disabled={current === 0}
            onClick={() => move(current - 1)}
          >
            {graph.previous}
          </button>
          <span aria-live="polite" className="tabular-nums">
            {diff.pageRange(start + 1, end, items.length)}
          </span>
          <button
            type="button"
            className="rounded px-1 py-0.5 hover:text-foreground disabled:opacity-40"
            disabled={current === last}
            onClick={() => move(current + 1)}
          >
            {graph.next}
          </button>
        </div>
      )}
      <ul className={className}>
        {items.slice(start, end).map((item, offset) => (
          <li
            key={rowKey(item)}
            aria-setsize={items.length}
            aria-posinset={start + offset + 1}
          >
            {render(item)}
          </li>
        ))}
      </ul>
    </>
  );
}
