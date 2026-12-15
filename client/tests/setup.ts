import "@testing-library/jest-dom";

// 某些 Node 版本下 jsdom 的 localStorage 不可用；用内存 Storage 验证偏好读写。
const storedValues = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: {
    get length() {
      return storedValues.size;
    },
    clear: () => storedValues.clear(),
    getItem: (key: string) => storedValues.get(key) ?? null,
    key: (index: number) => [...storedValues.keys()][index] ?? null,
    removeItem: (key: string) => storedValues.delete(key),
    setItem: (key: string, value: string) =>
      storedValues.set(key, String(value)),
  } satisfies Storage,
});

// jsdom 未实现 ResizeObserver，但 Radix / sonner / 图表等在挂载时会构造它。
class ResizeObserverPolyfill implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver =
    ResizeObserverPolyfill as unknown as typeof ResizeObserver;
}

// jsdom 未实现 matchMedia，theme-provider 里的系统主题检测需要它。
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

// jsdom 未实现 SVG 的 getBBox()。vendored 的 Netron grapher 在测量文字时直接
// 调用它，缺失会抛 `this.text.getBBox is not a function` 并让整张图渲染失败
// （core.ts 会捕获并打日志，所以测试看似"通过"却什么都没画）。
// 这里给一个固定尺寸的假实现：布局在测试里不需要真实宽度，只需要能跑完。
if (typeof SVGElement !== "undefined" && !("getBBox" in SVGElement.prototype)) {
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    writable: true,
    configurable: true,
    value(this: SVGElement): DOMRect {
      return {
        x: 0,
        y: 0,
        width: 14,
        height: 8,
        top: 0,
        right: 14,
        bottom: 8,
        left: 0,
        toJSON: () => ({}),
      } as DOMRect;
    },
  });
}
