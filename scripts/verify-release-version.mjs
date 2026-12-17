#!/usr/bin/env node
// 校验发布 tag 与 workspace 版本一致。
//
// 版本只在根目录 Cargo.toml 的 `[workspace.package] version` 维护；
// Tauri 的 bundle/updater 版本会回退到 Cargo 的 `CARGO_PKG_VERSION`。
// tag 只负责触发发布，两者不一致会导致客户端永远不认为有新版本。

import fs from "node:fs";
import { pathToFileURL } from "node:url";

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) continue;
    args[arg.slice(2)] = argv[index + 1];
    index += 1;
  }
  return args;
}

function requireValue(value, name) {
  if (!value || !String(value).trim()) {
    throw new Error(`Missing required value: ${name}`);
  }
  return String(value).trim();
}

function readTomlPackageVersion(text) {
  const section = /^\[workspace\.package\]\s*$([\s\S]*?)^\[/m.exec(`${text}\n[`);
  const scope = section ? section[1] : text;
  const match = /^version\s*=\s*"([^"]+)"/m.exec(scope);
  if (!match) {
    throw new Error("Could not find package version in Cargo.toml");
  }
  return match[1];
}

function verifyReleaseVersion({ tag, cargoTomlPath }) {
  const match = TAG.exec(tag);
  if (!match) {
    throw new Error(`Release tag must look like v1.2.3, got: ${tag}`);
  }
  const tagVersion = match[1];
  if (!SEMVER.test(tagVersion)) {
    throw new Error(`Release tag version must be valid SemVer, got: ${tagVersion}`);
  }

  const cargoVersion = readTomlPackageVersion(fs.readFileSync(cargoTomlPath, "utf8"));
  if (!SEMVER.test(cargoVersion)) {
    throw new Error(`Cargo.toml version must be valid SemVer, got: ${cargoVersion}`);
  }
  if (tagVersion !== cargoVersion) {
    throw new Error(`Version mismatch: tag ${tag} vs Cargo.toml ${cargoVersion}`);
  }

  return { tagVersion, version: cargoVersion };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = verifyReleaseVersion({
    tag: requireValue(args.tag, "tag"),
    cargoTomlPath: requireValue(args["cargo-toml"], "cargo-toml"),
  });
  process.stdout.write(`${result.version}\n`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

export { readTomlPackageVersion, verifyReleaseVersion };
