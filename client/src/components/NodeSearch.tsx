import { useMessages } from "@/lib/i18n";
import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Search, X } from "lucide-react";
import type { GraphView, RenderNode } from "@/types/loom";

interface Props {
  setSidebarOpen: (open: boolean) => void;
  searchRef: RefObject<() => void>;
  left: GraphView;
  right?: GraphView;
  onSelect: (node: RenderNode) => void;
}

const PAGE_SIZE = 50;

export function NodeSearch({
  searchRef,
  left,
  right,
  onSelect,
  setSidebarOpen,
}: Props) {
  const { graph } = useMessages();
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const term = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!term || !open) return [];
    const exact: RenderNode[] = [];
    const partial: RenderNode[] = [];
    function match(node: RenderNode) {
      const name = node.detail.name.toLowerCase();
      if (name === term) exact.push(node);
      else if (name.includes(term)) partial.push(node);
    }
    left.nodes.forEach(match);
    if (right) {
      const names = new Map(left.nodes.map((n) => [n.id, n.detail.name]));
      for (const node of right.nodes) {
        if (names.get(node.id) !== node.detail.name) match(node);
      }
    }
    return exact.concat(partial);
  }, [left, right, term, open]);

  useEffect(() => {
    current.current?.scrollIntoView?.({ block: "nearest" });
  }, [matches, index]);

  function show() {
    setSidebarOpen(true);
    setOpen(true);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  }
  useImperativeHandle(searchRef, () => show, [setSidebarOpen]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        show();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [setSidebarOpen]);

  if (!open) return null;
  const start = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
  function choose(i: number) {
    setIndex(i);
    onSelect(matches[i]);
    input.current?.focus();
  }
  return (
    <section
      className="flex max-h-[45%] shrink-0 flex-col border-b border-border bg-background px-3 py-3 text-xs"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-input bg-card px-2.5 py-2 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/10">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            ref={input}
            aria-label={graph.searchName}
            placeholder={graph.searchName}
            className="min-w-0 flex-1 bg-transparent outline-none"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !matches.length) return;
              if (event.key === "Enter") choose(index);
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const delta = event.key === "ArrowDown" ? 1 : -1;
                setIndex((index + delta + matches.length) % matches.length);
              }
            }}
          />
          {term && (
            <span
              className="shrink-0 tabular-nums text-muted-foreground"
              aria-live="polite"
            >
              {matches.length ? index + 1 : 0}/{matches.length}
            </span>
          )}
        </label>
        <button
          aria-label={graph.closeSearch}
          title={`${graph.closeSearch} (Esc)`}
          onClick={() => setOpen(false)}
          className="rounded-sm p-1.5 text-muted-foreground hover:bg-surface-hover hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </div>
      {term && !matches.length && (
        <p className="p-2 text-muted-foreground">{graph.noResults}</p>
      )}
      {matches.length > 0 && (
        <div className="mt-2 overflow-y-auto">
          {matches.slice(start, start + PAGE_SIZE).map((node, offset) => (
            <button
              key={start + offset}
              title={node.detail.name}
              ref={index === start + offset ? current : null}
              onClick={() => choose(start + offset)}
              aria-current={index === start + offset}
              className="flex w-full items-center gap-2 rounded-sm px-2.5 py-2 text-left hover:bg-surface-hover aria-[current=true]:bg-primary-subtle"
            >
              <span className="min-w-0 flex-1 font-mono [overflow-wrap:anywhere]">
                {node.detail.name}
              </span>
              <span className="max-w-[36%] truncate text-muted-foreground">
                {node.label}
              </span>
            </button>
          ))}
        </div>
      )}
      {matches.length > PAGE_SIZE && (
        <div className="flex justify-between pt-1">
          <button disabled={!start} onClick={() => setIndex(start - PAGE_SIZE)}>
            {graph.previous}
          </button>
          <button
            disabled={start + PAGE_SIZE >= matches.length}
            onClick={() => setIndex(start + PAGE_SIZE)}
          >
            {graph.next}
          </button>
        </div>
      )}
    </section>
  );
}
