// Run from the repository root with Node.js after updating 3rd/netron.
import { readFileSync, writeFileSync } from "node:fs";

const metadata = JSON.parse(readFileSync("3rd/netron/source/onnx-metadata.json", "utf8"));
const table = {};
const slots = (ports = []) => ports.map(({ name, list }) => [name, Number(!!list)]);
for (const op of metadata) {
  const domain = (table[op.module] ??= {});
  const versions = (domain[op.name] ??= []);
  const dataTypes = (op.attributes ?? []).filter(a => a.type === "DataType").map(a => a.name);
  versions.push([op.version, slots(op.inputs), slots(op.outputs), dataTypes]);
}
writeFileSync(new URL("./op-inputs.json", import.meta.url), JSON.stringify(table) + "\n");
