/**
 * Tauri 命令的 typed wrapper。
 *
 * UI 层只通过这里跟后端说话，不直接 `invoke`：
 *
 * - 命令名和参数名只在这一处出现，改名时只改一个地方；
 * - 返回值有确切类型（`invoke` 本身是 `Promise<unknown>` 级别的宽容）；
 * - 错误统一成 {@link LoomApiError}，UI 用 `instanceof` 一处判定即可。
 *
 * 命令定义见 client/src-tauri/src/commands/。
 */

import { invoke } from "@tauri-apps/api/core";
import type { Messages } from "@/lib/messages/zh";
import type {
  AppUpdateCheckResult,
  BuildInfo,
  DiffView,
  GraphView,
  NodeDetail,
  ProfileTrace,
} from "@/types/loom";

/**
 * Rust 侧 `CommandError` 目前会给出的 kind。
 *
 * 只是给 UI 的 switch 做参考，**不要**用它去收窄 `LoomApiError.kind`：Rust 那边
 * `kind` 是 `String`，后端新增种类时前端不该因此类型报错，未知 kind 按
 * `default` 分支兜底即可。
 */
export type LoomApiErrorKind =
  "io" | "parse" | "malformed" | "internal" | "update";

/**
 * 命令层错误。
 *
 * Tauri rejects with a Rust `CommandError`: the error kind, the diagnostic
 * message, and an optional code for choosing more specific localized copy.
 *
 * 之所以要包一层而不是直接把裸对象往 UI 传：只有 `instanceof LoomApiError`
 * 才能可靠地区分"后端错误"和"前端自身抛的异常"。
 */
export class LoomApiError extends Error {
  /** 机器可读的错误种类，取值见 {@link LoomApiErrorKind}。 */
  kind: string;

  constructor(
    kind: string,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    // 继承内置 Error 时必须手动修 name，否则日志里显示成 "Error"。
    this.name = "LoomApiError";
    this.kind = kind;
  }
}

/**
 * 把 invoke reject 出来的任意值收敛成 {@link LoomApiError}。
 *
 * 正常情况下后端给的是 `CommandError`；但 invoke 本身也可能因为命令不存在、
 * IPC 断开等原因抛出字符串或前端异常，这些没有 `kind` 可判别，统一归到
 * `internal`，避免 UI 层为"错误对象形状不对"再写一层分支。
 */
function toLoomApiError(raw: unknown): LoomApiError {
  if (raw instanceof LoomApiError) {
    return raw;
  }
  if (typeof raw === "object" && raw !== null) {
    const { kind, message, code } = raw as {
      kind?: unknown;
      message?: unknown;
      code?: unknown;
    };
    return new LoomApiError(
      typeof kind === "string" ? kind : "internal",
      typeof message === "string" ? message : String(raw),
      typeof code === "string" ? code : undefined,
    );
  }
  return new LoomApiError("internal", String(raw));
}

/** Localize Loom's explanation while keeping the original diagnostic available. */
export function describeCommandError(
  error: unknown,
  messages: Messages,
): string {
  if (error instanceof LoomApiError) {
    const { kind, code, message } = error;
    switch (code) {
      case "invalidJson":
      case "invalidTrace":
      case "noTimedEvents":
        return messages.profile[code];
      case "update_state":
      case "no_pending_update":
      case "init_updater":
      case "download_update":
      case "install_update":
        return message
          ? messages.update[code] + " " + message
          : messages.update[code];
    }
    if (kind === "io" || kind === "parse" || kind === "malformed") {
      return message
        ? messages.errors[kind] + " " + message
        : messages.errors[kind];
    }
  }
  return error instanceof Error ? error.message : String(error);
}

async function command<T>(
  name: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(name, args);
  } catch (raw) {
    throw toLoomApiError(raw);
  }
}

export type ModelResponse<T> = T & { session: number };

export interface ModelRef {
  session: number;
  side: "left" | "right";
}

export function openModel(
  path: string,
  request: number,
): Promise<ModelResponse<GraphView>> {
  return command("open_model", { path, request });
}

export function diffModels(
  left: string,
  right: string,
  request: number,
): Promise<ModelResponse<DiffView>> {
  return command("diff_models", { left, right, request });
}

export function nodeDetail(model: ModelRef, id: string): Promise<NodeDetail> {
  return command("node_detail", { ...model, id });
}

export function readProfile(path: string): Promise<ProfileTrace> {
  return command("read_profile", { path });
}

export function getBuildInfo(): Promise<BuildInfo> {
  return command("get_build_info");
}

export function getAppUpdateState(): Promise<AppUpdateCheckResult | null> {
  return command("get_app_update_state");
}

export function checkAppUpdate(force = false): Promise<AppUpdateCheckResult> {
  return command("check_app_update", { force });
}

export function installAppUpdate(): Promise<boolean> {
  return command("install_app_update");
}

export function tensorPreview(
  model: ModelRef,
  name: string,
  location: [number, number, number] | null,
): Promise<string[] | null> {
  return command("tensor_preview", { ...model, name, location });
}
