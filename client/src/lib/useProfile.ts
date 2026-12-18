import { useMessages } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { describeCommandError, readProfile } from "@/lib/api";
import {
  analyzeProfile,
  createProfileMatcher,
  formatDuration,
  parseProfile,
  ProfileError,
  type ProfileDocument,
} from "@/lib/profiling";
import type { PerformanceMark } from "@/netron-render/types";
import type { GraphView } from "@/types/loom";

export function useProfile(view: GraphView, labelCount: number) {
  const messages = useMessages();
  const copy = messages.profile;
  const [loaded, setLoaded] = useState<{
    name: string;
    data: ProfileDocument;
  } | null>(null);
  const [runId, setRunId] = useState<number | null>(null);
  const [eventId, selectEvent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const pending = useRef(0);
  useEffect(
    () => () => {
      pending.current++;
    },
    [],
  );
  const match = useMemo(() => createProfileMatcher(view.nodes), [view.nodes]);
  const nodes = useMemo(
    () => new Map(view.nodes.map((node) => [node.id, node])),
    [view.nodes],
  );
  const analysis = useMemo(
    () => (loaded ? analyzeProfile(loaded.data, match, runId) : null),
    [loaded, match, runId],
  );
  const marks = useMemo(() => {
    if (!analysis) return undefined;
    const max = analysis.hotspots[0]?.total ?? 0;
    const result = new Map<string, PerformanceMark>();
    analysis.hotspots.forEach((entry, index) => {
      const name = nodes.get(entry.nodeId)?.detail.name || entry.nodeId;
      const duration = formatDuration(entry.total);
      result.set(entry.nodeId, {
        label: index < labelCount && entry.total > 0 ? duration : undefined,
        title: copy.graphTooltip(name, duration, entry.calls.length),
        intensity: max > 0 ? Math.sqrt(entry.total / max) : 0,
      });
    });
    return result;
  }, [analysis, nodes, labelCount, copy]);

  async function importFile() {
    const ticket = ++pending.current;
    setBusy(true);
    setError(null);
    try {
      const path = await open({
        multiple: false,
        directory: false,
        filters: [{ name: copy.fileType, extensions: ["json"] }],
      });
      if (path === null || ticket !== pending.current) return;
      const json = await readProfile(path);
      if (ticket !== pending.current) return;
      const data = parseProfile(json);
      const name =
        path.slice(
          Math.max(path.lastIndexOf("/"), path.lastIndexOf("\u005c")) + 1,
        ) || path;
      setLoaded({ name, data });
      setRunId(null);
      selectEvent(null);
    } catch (reason) {
      if (ticket === pending.current) setError({ cause: reason });
    } finally {
      if (ticket === pending.current) setBusy(false);
    }
  }

  return {
    loaded,
    analysis,
    runId,
    eventId,
    selectEvent,
    busy,
    error:
      error === null
        ? null
        : error.cause instanceof ProfileError
          ? copy[error.cause.reason]
          : describeCommandError(error.cause, messages),
    importFile,
    marks,
    nodes,
    selectRun(id: number | null) {
      setRunId(id);
      selectEvent(null);
    },
  };
}

export type ProfileState = ReturnType<typeof useProfile>;
