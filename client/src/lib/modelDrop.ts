export type ModelDropIntent =
  | { kind: "single"; path: string }
  | { kind: "diff"; left: string; right: string }
  | { kind: "invalid"; message: string };

/** Turn native file-drop paths into one unambiguous model action. */
export function classifyModelDrop(paths: string[]): ModelDropIntent {
  if (paths.length === 0) {
    return { kind: "invalid", message: "没有检测到文件。" };
  }
  if (paths.some((path) => !/\.onnx$/i.test(path))) {
    return {
      kind: "invalid",
      message: "只能拖入 .onnx 文件。",
    };
  }
  if (paths.length > 2) {
    return {
      kind: "invalid",
      message: "一次最多拖入两个 .onnx 文件。",
    };
  }
  if (paths.length === 1) {
    return { kind: "single", path: paths[0]! };
  }
  return { kind: "diff", left: paths[0]!, right: paths[1]! };
}
