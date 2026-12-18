const SHOW_ATTRIBUTES_KEY = "loom-show-attributes";
const SHOW_MINIMAP_KEY = "loom-show-minimap";
const PROFILE_LABEL_COUNT_KEY = "loom-profile-label-count";
const DEFAULT_PROFILE_LABEL_COUNT = 20;
const LANGUAGE_KEY = "loom-language";

export type Language = "zh-CN" | "en";

export function readLanguage(): Language {
  try {
    return window.localStorage.getItem(LANGUAGE_KEY) === "en" ? "en" : "zh-CN";
  } catch {
    return "zh-CN";
  }
}

export function storeLanguage(language: Language): void {
  try {
    window.localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    // The choice still applies for this session.
  }
}

/** Attribute visibility is a presentation preference; the model data is unchanged. */
export function readShowAttributes(): boolean {
  try {
    return window.localStorage.getItem(SHOW_ATTRIBUTES_KEY) === "true";
  } catch {
    // 存储不可用时使用与 Netron 一致的默认值。
    return false;
  }
}

export function storeShowAttributes(show: boolean): void {
  try {
    window.localStorage.setItem(SHOW_ATTRIBUTES_KEY, String(show));
  } catch {
    // 设置仍对本次会话生效，只是无法跨重启保留。
  }
}

/** Keep the canvas uncluttered until the user explicitly enables the minimap. */
export function readShowMinimap(): boolean {
  try {
    return window.localStorage.getItem(SHOW_MINIMAP_KEY) === "true";
  } catch {
    return false;
  }
}

export function storeShowMinimap(show: boolean): void {
  try {
    window.localStorage.setItem(SHOW_MINIMAP_KEY, String(show));
  } catch {
    // 设置仍对本次会话生效，只是无法跨重启保留。
  }
}

export function parseProfileLabelCount(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : null;
}

export function readProfileLabelCount(): number {
  try {
    const saved = window.localStorage.getItem(PROFILE_LABEL_COUNT_KEY) ?? "";
    return parseProfileLabelCount(saved) ?? DEFAULT_PROFILE_LABEL_COUNT;
  } catch {
    return DEFAULT_PROFILE_LABEL_COUNT;
  }
}

export function storeProfileLabelCount(count: number): void {
  try {
    window.localStorage.setItem(PROFILE_LABEL_COUNT_KEY, String(count));
  } catch {
    // 设置仍对本次会话生效，只是无法跨重启保留。
  }
}
