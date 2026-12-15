import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { diffModels, LoomApiError, openModel } from "@/lib/api";
import { classifyModelDrop } from "@/lib/modelDrop";
import { isTauriRuntime } from "@/lib/platform";
import type { DiffView, GraphView } from "@/types/loom";

type Mode = "single" | "diff";

export type ModelLoad =
  | { mode: Mode; status: "idle" | "loading" }
  | { mode: Mode; status: "error"; message: string }
  | { mode: "single"; status: "ready"; request: number; data: GraphView }
  | { mode: "diff"; status: "ready"; request: number; data: DiffView };

export interface ModelDropState {
  active: boolean;
  paths: string[];
  error: string | null;
}

function describeError(error: unknown): string {
  if (error instanceof LoomApiError) {
    return `${error.kind}: ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function pickFile() {
  return openDialog({
    multiple: false,
    directory: false,
    filters: [{ name: "ONNX 模型", extensions: ["onnx"] }],
  });
}

export function useModelLoader() {
  const [load, setLoad] = useState<ModelLoad>({
    mode: "single",
    status: "idle",
  });
  const latest = useRef(0);
  const [modelDrop, setModelDrop] = useState<ModelDropState>({
    active: false,
    paths: [],
    error: null,
  });

  // 自检可以直接传入路径。若两次加载重叠，只有最后一次可以更新界面。
  const open = useCallback(
    async (mode: Mode, path?: string, otherPath?: string) => {
      const request = ++latest.current;
      const commit = (state: ModelLoad) => {
        if (request === latest.current) setLoad(state);
      };

      try {
        const left = path ?? (await pickFile());
        if (request !== latest.current) return;
        if (left === null) return commit({ mode, status: "idle" });
        if (mode === "single") {
          commit({ mode, status: "loading" });
          commit({
            mode,
            request,
            status: "ready",
            data: await openModel(left),
          });
          return;
        }
        const right = otherPath ?? (await pickFile());
        if (request !== latest.current) return;
        if (right === null) return commit({ mode, status: "idle" });
        commit({ mode, status: "loading" });
        commit({
          mode,
          request,
          status: "ready",
          data: await diffModels(left, right),
        });
      } catch (error) {
        commit({ mode, status: "error", message: describeError(error) });
      }
    },
    [],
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
            error: intent.message,
          });
          return;
        }
        setModelDrop({ active: false, paths: [], error: null });
        if (intent.kind === "single") {
          void open("single", intent.path);
        } else {
          void open("diff", intent.left, intent.right);
        }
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
  }, [open]);

  useEffect(() => {
    const w = window as Window & {
      __loomSelfCheckLoad?: (path: string) => Promise<void>;
      __loomSelfCheckDiff?: (left: string, right: string) => Promise<void>;
    };
    w.__loomSelfCheckLoad = (path) => open("single", path);
    w.__loomSelfCheckDiff = (left, right) => open("diff", left, right);
    return () => {
      ++latest.current;
      delete w.__loomSelfCheckLoad;
      delete w.__loomSelfCheckDiff;
    };
  }, [open]);

  const dismissModelDropError = useCallback(() => {
    setModelDrop((current) => ({ ...current, error: null }));
  }, []);

  return { load, open, modelDrop, dismissModelDropError };
}
