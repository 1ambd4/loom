import { useMessages } from "@/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { diffModels, openModel, type ModelResponse } from "@/lib/api";
import { classifyModelDrop, type ModelDropError } from "@/lib/modelDrop";
import { isTauriRuntime } from "@/lib/platform";
import type { DiffView, GraphView } from "@/types/loom";

type Mode = "single" | "diff";

export type ModelLoad =
  | { mode: Mode; status: "idle" | "loading" }
  | { mode: Mode; status: "error"; error: unknown }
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

export function useModelLoader() {
  const { app } = useMessages();
  const fileType = useRef(app.modelFiles);
  fileType.current = app.modelFiles;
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
      const request = ++loadSequence;
      latest.current = request;
      const commit = (state: ModelLoad) => {
        if (request === latest.current) setLoad(state);
      };

      try {
        const left = path ?? (await pickFile(fileType.current));
        if (request !== latest.current) return;
        if (left === null) return commit({ mode, status: "idle" });
        if (mode === "single") {
          commit({ mode, status: "loading" });
          commit({
            mode,
            request,
            status: "ready",
            data: await openModel(left, request),
          });
          return;
        }
        const right = otherPath ?? (await pickFile(fileType.current));
        if (request !== latest.current) return;
        if (right === null) return commit({ mode, status: "idle" });
        commit({ mode, status: "loading" });
        commit({
          mode,
          request,
          status: "ready",
          data: await diffModels(left, right, request),
        });
      } catch (error) {
        commit({ mode, status: "error", error });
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
            error: intent.reason,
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
