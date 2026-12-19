import { useMessages } from "@/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { diffModels, openModel, type ModelResponse } from "@/lib/api";
import { classifyModelDrop, type ModelDropError } from "@/lib/modelDrop";
import { isTauriRuntime } from "@/lib/platform";
import type { DiffView, GraphView } from "@/types/loom";

export type ModelMode = "single" | "diff";

export type ModelSource =
  | { mode: "single"; path: string }
  | { mode: "diff"; left: string; right: string };

export type ModelLoad =
  | { status: "idle" | "loading" }
  | {
      status: "error";
      source: ModelSource;
      previous: ModelSource | null;
      error: unknown;
    }
  | {
      mode: "single";
      status: "ready";
      request: number;
      data: ModelResponse<GraphView>;
    }
  | {
      mode: "diff";
      status: "ready";
      request: number;
      data: ModelResponse<DiffView>;
    };

// Monotonic across renderer remounts, while the native workspace can outlive them.
let loadSequence = Date.now() * 1000;

export interface ModelDropState {
  active: boolean;
  paths: string[];
  error: ModelDropError | null;
}

function pickFile(fileType: string) {
  return openDialog({
    multiple: false,
    directory: false,
    filters: [{ name: fileType, extensions: ["onnx"] }],
  });
}

function sameSource(a: ModelSource, b: ModelSource) {
  return a.mode === "single"
    ? b.mode === "single" && a.path === b.path
    : b.mode === "diff" && a.left === b.left && a.right === b.right;
}

export function useModelLoader() {
  const { app } = useMessages();
  const fileType = useRef(app.modelFiles);
  fileType.current = app.modelFiles;
  const [load, setLoad] = useState<ModelLoad>({ status: "idle" });
  const latest = useRef(0);
  const lastOpened = useRef<ModelSource | null>(null);
  const picking = useRef(false);
  const [pickerError, setPickerError] = useState<{
    mode: ModelMode;
    error: unknown;
  } | null>(null);
  const [modelDrop, setModelDrop] = useState<ModelDropState>({
    active: false,
    paths: [],
    error: null,
  });

  const loadSource = useCallback(async (source: ModelSource) => {
    const request = ++loadSequence;
    latest.current = request;
    setPickerError(null);
    setLoad({ status: "loading" });

    try {
      const next: ModelLoad =
        source.mode === "single"
          ? {
              mode: "single",
              status: "ready",
              request,
              data: await openModel(source.path, request),
            }
          : {
              mode: "diff",
              status: "ready",
              request,
              data: await diffModels(source.left, source.right, request),
            };
      if (request !== latest.current) return;
      lastOpened.current = source;
      setLoad(next);
    } catch (error) {
      if (request !== latest.current) return;
      const previous = lastOpened.current;
      setLoad({
        status: "error",
        source,
        error,
        previous: previous && !sameSource(previous, source) ? previous : null,
      });
    }
  }, []);

  const open = useCallback(
    async (mode: ModelMode) => {
      if (picking.current) return;
      picking.current = true;
      const request = latest.current;
      let source: ModelSource;
      try {
        const left = await pickFile(fileType.current);
        if (left === null || request !== latest.current) return;
        if (mode === "single") {
          source = { mode, path: left };
        } else {
          const right = await pickFile(fileType.current);
          if (right === null || request !== latest.current) return;
          source = { mode, left, right };
        }
      } catch (error) {
        if (request === latest.current) setPickerError({ mode, error });
        return;
      } finally {
        picking.current = false;
      }
      // Opening a dialog does not touch the current session. A drop or a
      // completed selection starts the next load and supersedes pending pickers.
      await loadSource(source);
    },
    [loadSource],
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (disposed) return;
        if (payload.type === "enter") {
          setModelDrop({ active: true, paths: payload.paths, error: null });
          return;
        }
        if (payload.type === "over") return;
        if (payload.type === "leave") {
          setModelDrop((current) => ({
            ...current,
            active: false,
            paths: [],
          }));
          return;
        }

        const intent = classifyModelDrop(payload.paths);
        if (intent.kind === "invalid") {
          setModelDrop({
            active: false,
            paths: [],
            error: intent.reason,
          });
          return;
        }
        setModelDrop({ active: false, paths: [], error: null });
        void loadSource(
          intent.kind === "single"
            ? { mode: "single", path: intent.path }
            : { mode: "diff", left: intent.left, right: intent.right },
        );
      })
      .then((remove) => {
        if (disposed) remove();
        else unlisten = remove;
      })
      .catch((error: unknown) => {
        // Opening through the native dialog still works when drag/drop setup fails.
        console.error("[model-drop]", error);
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadSource]);

  useEffect(() => {
    const w = window as Window & {
      __loomSelfCheckLoad?: (path: string) => Promise<void>;
      __loomSelfCheckDiff?: (left: string, right: string) => Promise<void>;
    };
    w.__loomSelfCheckLoad = (path) => loadSource({ mode: "single", path });
    w.__loomSelfCheckDiff = (left, right) =>
      loadSource({ mode: "diff", left, right });
    return () => {
      ++latest.current;
      delete w.__loomSelfCheckLoad;
      delete w.__loomSelfCheckDiff;
    };
  }, [loadSource]);

  const dismissModelDropError = useCallback(() => {
    setModelDrop((current) => ({ ...current, error: null }));
  }, []);

  return {
    load,
    open,
    loadSource,
    pickerError,
    dismissPickerError: () => setPickerError(null),
    modelDrop,
    dismissModelDropError,
  };
}
