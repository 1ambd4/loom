#!/usr/bin/env node
// 校验发布 tag 与各处版本一致。
//
// Tauri updater 比较版本时使用 tauri.conf.json 的 `version`（编译进 bundle 的
// SemVer），tag 只负责触发发布；两者不一致会导致客户端永远不认为有新版本。
// 同时要求 Cargo workspace 与前端 package.json 的版本一致，避免 UI 与更新器
// 展示不同版本。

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

function verifyReleaseVersion({ tag, tauriConfPath, cargoTomlPath, packageJsonPath }) {
  const match = TAG.exec(tag);
  if (!match) {
    throw new Error(`Release tag must look like v1.2.3, got: ${tag}`);
  }
  const tagVersion = match[1];
  if (!SEMVER.test(tagVersion)) {
    throw new Error(`Release tag version must be valid SemVer, got: ${tagVersion}`);
  }

  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
  const tauriVersion = String(tauriConf.version ?? "").trim();
  if (!SEMVER.test(tauriVersion)) {
    throw new Error(`tauri.conf.json version must be valid SemVer, got: ${tauriVersion}`);
  }

  const cargoVersion = readTomlPackageVersion(fs.readFileSync(cargoTomlPath, "utf8"));
  const packageVersion = String(
    JSON.parse(fs.readFileSync(packageJsonPath, "utf8")).version ?? "",
  ).trim();

  const mismatches = [];
  if (tagVersion !== tauriVersion) {
    mismatches.push(`tag ${tag} vs tauri.conf.json ${tauriVersion}`);
  }
  if (cargoVersion !== tauriVersion) {
    mismatches.push(`Cargo.toml ${cargoVersion} vs tauri.conf.json ${tauriVersion}`);
  }
  if (packageVersion !== tauriVersion) {
    mismatches.push(`client/package.json ${packageVersion} vs tauri.conf.json ${tauriVersion}`);
  }
  if (mismatches.length > 0) {
    throw new Error(`Version mismatch: ${mismatches.join("; ")}`);
  }

  return { tagVersion, version: tauriVersion };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = verifyReleaseVersion({
    tag: requireValue(args.tag, "tag"),
    tauriConfPath: requireValue(args["tauri-conf"], "tauri-conf"),
    cargoTomlPath: requireValue(args["cargo-toml"], "cargo-toml"),
    packageJsonPath: requireValue(args["package-json"], "package-json"),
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
