/**
 * Type declarations for the vendored Netron 9.4.0 grapher kernel.
 *
 * `grapher.js` and `dagre.js` are plain ESM JavaScript (vendored verbatim from
 * https://github.com/lutzroeder/netron, see the header comment in each file).
 * `client/tsconfig.json` does not enable `allowJs`, so TypeScript needs explicit
 * declarations for them. `./grapher.d.ts` and `./dagre.d.ts` are one-line
 * re-export shims so that the `import ... from "./netron/grapher.js"` specifiers
 * resolve to these declarations.
 *
 * These are intentionally permissive (`any` where the upstream contract is
 * unclear): the goal is a type-checked call site, not a full port of Netron's
 * internal type graph. Nothing here changes runtime behaviour.
 */

/** Options bag read by `Graph.layout()` (`grapher.js` reads `this.options.direction`). */
export interface GraphOptions {
  direction?: "vertical" | "horizontal";
  [key: string]: any;
}

/** One `key = value` row inside a node's argument list. */
export declare class Argument {
  constructor(name: string | null, content: any);
  name: string | null;
  content: any;
  /** Rendered between name and value, e.g. `' = '`. */
  separator: string;
  /** Optional `<title>` tooltip. */
  tooltip: string;
  /** `'node'` / `'node[]'` when `content` embeds node references. */
  type?: "node" | "node[]";
  /** Extra CSS class for the rendered argument row. */
  className?: string;
  width: number;
  height: number;
  x: number;
  y: number;
  element?: SVGElement;
  build(document: Document, parent: Element): void;
  measure(): Promise<void>;
  layout(): Promise<void>;
  update(): void;
}

/** The node body below the title bar (Netron renders it as a white argument table). */
export declare class ArgumentList {
  argument(name: string | null, value: any): Argument;
  /** Required: `argument()` only constructs the item, it does not register it. */
  add(item: Argument): void;
  on(event: string, callback: (...args: any[]) => void): void;
  emit(event: string, ...args: any[]): void;
  build(document: Document, parent: Element): void;
  measure(): Promise<void>;
  layout(): Promise<void>;
  update(): void;
  width: number;
  height: number;
  x: number;
  y: number;
}

/** A row in the node title bar. */
export declare class HeaderEntry {
  constructor(id: string | null, classes?: string[] | null);
  id: string | null;
  classes?: string[] | null;
  /** Title text. Left unset Netron renders a non-breaking space. */
  content: string;
  /** Horizontal padding in px (default 7). */
  padding: number;
  tooltip: string;
  width: number;
  height: number;
  tx: number;
  ty: number;
  element?: SVGElement;
  on(event: "click", callback: (entry: HeaderEntry) => void): void;
  build(document: Document, parent: Element): void;
  measure(): Promise<void>;
}

/** The node title bar (`node.header()`). */
export declare class Header {
  add(id: string | null, classes?: string[] | null): HeaderEntry;
}

/** Placeholder block shipped by Netron; `width` is always 0 — do not use. */
export declare class Canvas {
  width: number;
  height: number;
  build(document: Document, parent: Element): void;
  update(): void;
}

/** A graph node. `name` is the identity used by `Graph.setNode()`. */
export declare class Node {
  constructor();
  /** Graph key. Required. */
  name: string;
  /** Extra CSS classes, merged into `class="node <class>"` at build time. */
  class?: string;
  /** Optional DOM id (leave unset — DOM ids are document-global). */
  id?: string;
  width: number;
  height: number;
  /** Centre coordinates, written by `Graph.layout()`/`Graph.update()`. */
  x: number;
  y: number;
  element?: SVGElement;
  border?: SVGPathElement;
  blocks: any[];
  header(): Header;
  list(): ArgumentList;
  canvas(): Canvas;
  build(document: Document, parent: Element): void;
  measure(): Promise<void>;
  layout(): Promise<void>;
  update(): void;
  select(): SVGElement[];
  deselect(): void;
}

/** A directed edge between two `Node` instances. */
export declare class Edge {
  constructor(from: Node, to: Node);
  from: Node;
  to: Node;
  status?: import("../types").DiffStatus;
  /** Graph key source — must be assigned manually, the constructor only sets `from`. */
  v: string;
  w: string;
  /** Text label; also used as the truthiness gate for the label `<text>` element. */
  label?: string;
  /** Extra CSS classes, merged into `class="edge-path <class>"` at build time. */
  class?: string;
  /** Bend points; assigned by `Graph.layout()` or by the shared-layout router. */
  points?: Array<{ x: number; y: number }>;
  /** Label centre, assigned by `Graph.layout()`. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  element?: SVGElement;
  hitTest?: SVGElement;
  labelElement?: SVGElement;
  build(
    document: Document,
    edgePathGroup: Element,
    edgePathHitTestGroup: Element,
    edgeLabelGroup: Element,
  ): void;
  update(): void;
  select(): SVGElement[];
  deselect(): void;
}

/** The grapher root object: node/edge registry plus the build → measure → layout → update pipeline. */
export declare class Graph {
  constructor(compound?: boolean);
  /** Must be assigned before `layout()` (`layout()` dereferences `options.direction`). */
  options: GraphOptions;
  width: number;
  height: number;
  originX: number;
  originY: number;
  setNode(node: Node): void;
  setEdge(edge: Edge): void;
  setParent(node: string, parent: string): Graph;
  get nodes(): Map<string, any>;
  get edges(): Map<string, any>;
  hasNode(key: string): boolean;
  node(key: string): any;
  edge(v: string, w: string): any;
  parent(key: string): string | null;
  children(key?: string): string[] | null;
  build(document: Document, origin?: SVGGElement): void;
  measure(): Promise<void>;
  layout(worker?: any): Promise<unknown>;
  update(): void;
}
