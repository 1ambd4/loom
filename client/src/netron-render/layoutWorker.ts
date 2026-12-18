/** Vite emits a same-origin module worker, so no blob URL is needed. */
export const WORKER_LAYOUT_THRESHOLD = 1000;

export interface DagreRequest {
  nodes: Array<{ v: string; width: number; height: number; [key: string]: unknown }>;
  edges: Array<{ v: string; w: string; [key: string]: unknown }>;
  layout: Record<string, unknown>;
  state: Record<string, unknown>;
}

export type DagreResponse = DagreRequest & { type: "dagre.layout" };
export type WorkerReply = { ok: true; result: DagreResponse } | { ok: false; message: string };

export async function runDagre(input: DagreRequest, signal: AbortSignal): Promise<DagreResponse> {
  if (signal.aborted) throw signal.reason;
  let worker: Worker | undefined;
  try {
    worker = new Worker(new URL("./dagre.worker.ts", import.meta.url), { type: "module" });
  } catch {
    // Some WebView versions lack module worker support.
  }
  if (worker) {
    const instance = worker;
    const result = await new Promise<WorkerReply | null>((resolve, reject) => {
      const finish = () => {
        signal.removeEventListener("abort", abort);
        instance.terminate();
      };
      const abort = () => { finish(); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
      instance.onmessage = (event: MessageEvent<WorkerReply>) => { finish(); resolve(event.data); };
      instance.onerror = instance.onmessageerror = () => { finish(); resolve(null); };
      try { instance.postMessage(input); } catch { finish(); resolve(null); }
    });
    if (result) {
      if (!result.ok) throw new Error(result.message);
      return result.result;
    }
  }
  const { layout } = await import("./netron/dagre.js");
  if (signal.aborted) throw signal.reason;
  layout(input.nodes, input.edges, input.layout, input.state);
  return { ...input, type: "dagre.layout" };
}
