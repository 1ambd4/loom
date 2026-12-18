import { layout } from "./netron/dagre.js";
import type { DagreRequest, WorkerReply } from "./layoutWorker";

self.onmessage = ({ data }: MessageEvent<DagreRequest>) => {
  let reply: WorkerReply;
  try {
    layout(data.nodes, data.edges, data.layout, data.state);
    reply = { ok: true, result: { ...data, type: "dagre.layout" } };
  } catch (error) {
    reply = { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(reply);
};
