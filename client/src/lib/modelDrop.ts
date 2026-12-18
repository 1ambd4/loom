export type ModelDropError = "noFiles" | "wrongType" | "tooMany";

export type ModelDropIntent =
  | { kind: "single"; path: string }
  | { kind: "diff"; left: string; right: string }
  | { kind: "invalid"; reason: ModelDropError };

/** Turn native file-drop paths into one unambiguous model action. */
export function classifyModelDrop(paths: string[]): ModelDropIntent {
  if (paths.length === 0) {
    return { kind: "invalid", reason: "noFiles" };
  }
  if (paths.some((path) => !/\.onnx$/i.test(path))) {
    return {
      kind: "invalid",
      reason: "wrongType",
    };
  }
  if (paths.length > 2) {
    return {
      kind: "invalid",
      reason: "tooMany",
    };
  }
  if (paths.length === 1) {
    return { kind: "single", path: paths[0]! };
  }
  return { kind: "diff", left: paths[0]!, right: paths[1]! };
}
