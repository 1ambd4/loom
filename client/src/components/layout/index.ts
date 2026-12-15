// 布局外壳的统一出口：页面只需要从 `@/components/layout` 引一次，
// 不必记住每个组件落在哪个子路径。
//
// EmptyState / Spinner 在 `components/` 根目录（不属于 layout 的专属概念，
// 页面内容区也会用），这里一并重导出，避免消费方出现「有的从 layout 引、
// 有的从 components 引」的两套写法。
export { SplitPane } from "./SplitPane";
export type { SplitPaneProps } from "./SplitPane";

export { Toolbar, ToolbarButton, ToolbarSeparator } from "./Toolbar";
export type { ToolbarButtonProps, ToolbarProps } from "./Toolbar";

export { StatusBar } from "./StatusBar";
export type { StatusBarProps } from "./StatusBar";

export { EmptyState } from "../EmptyState";
export type { EmptyStateProps } from "../EmptyState";

export { Spinner } from "../Spinner";
export type { SpinnerProps } from "../Spinner";
