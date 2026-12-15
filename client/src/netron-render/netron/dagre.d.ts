/**
 * Declaration shim for the vendored `dagre.js` (see `./types.d.ts`).
 *
 * `dagre.layout(nodes, edges, layout, state)` mutates the arrays in place:
 * each `{ v, width, height }` node gains `x`/`y` (centre coordinates) and each
 * `{ v, w }` edge gains `points` (bend points).
 */
export declare function layout(nodes: any[], edges: any[], layout: any, state: any): void;
export declare const Graph: any;
