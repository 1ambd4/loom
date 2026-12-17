import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { checkAppUpdate, getAppUpdateState, installAppUpdate } from "@/lib/api";
import type { AppUpdateCheckResult, AppUpdateEventPayload } from "@/types/loom";

export interface AppUpdateController {
  /** 最近一次检查结果；`null` 表示尚未检查。 */
  result: AppUpdateCheckResult | null;
  checking: boolean;
  installing: boolean;
  /** 0–100；总大小未知时为 `null`。 */
  progress: number | null;
  error: string | null;
  check: (force: boolean) => Promise<AppUpdateCheckResult | null>;
  install: () => Promise<void>;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

/**
 * 「关于」页的更新状态机。
 *
 * 只调用 Rust 命令；进度来自 `app-update-event`，不依赖 updater 插件的前端权限。
 */
export function useAppUpdate(enabled: boolean): AppUpdateController {
  const [result, setResult] = useState<AppUpdateCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mounted = useRef(true);
  const downloaded = useRef(0);
  const total = useRef<number | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void getAppUpdateState()
      .then((saved) => {
        if (active && saved) setResult(saved);
      })
      .catch(() => {
        // 读取缓存失败不影响手动检查。
      });
    return () => {
      active = false;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let unlisten: UnlistenFn | null = null;
    let disposed = false;
    void listen<AppUpdateEventPayload>("app-update-event", (event) => {
      if (!mounted.current) return;
      const payload = event.payload;
      if (payload.event === "started") {
        downloaded.current = 0;
        total.current = payload.data.contentLength;
        setProgress(total.current && total.current > 0 ? 0 : null);
      } else if (payload.event === "progress") {
        downloaded.current += payload.data.chunkLength;
        if (total.current && total.current > 0) {
          setProgress(
            Math.min(
              100,
              Math.round((downloaded.current / total.current) * 100),
            ),
          );
        }
      } else if (payload.event === "finished") {
        setProgress(100);
      }
    })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      })
      .catch(() => {
        // 事件监听失败时仍可安装，只是没有下载进度。
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enabled]);

  const check = useCallback(
    async (force: boolean): Promise<AppUpdateCheckResult | null> => {
      setChecking(true);
      setError(null);
      try {
        const next = await checkAppUpdate(force);
        if (mounted.current) setResult(next);
        return next;
      } catch (cause) {
        if (mounted.current) setError(errorMessage(cause));
        return null;
      } finally {
        if (mounted.current) setChecking(false);
      }
    },
    [],
  );

  const install = useCallback(async (): Promise<void> => {
    setInstalling(true);
    setError(null);
    setProgress(null);
    downloaded.current = 0;
    total.current = null;
    try {
      await installAppUpdate();
      if (mounted.current) setInstalling(false);
    } catch (cause) {
      if (mounted.current) {
        setInstalling(false);
        setError(errorMessage(cause));
      }
    }
  }, []);

  return { result, checking, installing, progress, error, check, install };
}
