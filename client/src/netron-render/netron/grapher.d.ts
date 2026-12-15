/**
 * Declaration shim for the vendored `grapher.js` (see `./types.d.ts`).
 *
 * `client/tsconfig.json` has no `allowJs`, so `import { Graph } from "./grapher.js"`
 * resolves here instead of to the JavaScript source. Runtime still loads
 * `grapher.js`; this file only supplies types.
 */
export { Graph, Node, Edge, Argument, Header, HeaderEntry, ArgumentList, Canvas } from "./types";
export type { GraphOptions } from "./types";
