#!/usr/bin/env node
// 生成 Tauri updater 的 latest.json。
//
// 输入是 GitHub Release 的资产列表（`gh release view ... --json assets --jq .assets`）
// 与已下载的 `.sig` 文件；输出一份静态 manifest，按 Tauri updater v2 的
// platform key 约定列出每个平台的下载地址与签名。
//
// 只做确定性的组装：任何缺失的资产或签名都直接失败，不生成残缺的 feed，
// 避免客户端拿到一个无法安装的版本。

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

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

function assetUrl(repo, tag, name) {
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
}

function readSignature(sigDir, assetName) {
  const sigPath = path.join(sigDir, `${assetName}.sig`);
  if (!fs.existsSync(sigPath)) {
    throw new Error(`Missing updater signature: ${assetName}.sig`);
  }
  const signature = fs.readFileSync(sigPath, "utf8").trim();
  if (!signature) {
    throw new Error(`Empty updater signature: ${assetName}.sig`);
  }
  return signature;
}

function addPlatform(platforms, assets, sigDir, repo, tag, key, assetName) {
  const asset = assets.find((entry) => entry.name === assetName);
  if (!asset) {
    throw new Error(`Missing release asset: ${assetName}`);
  }
  platforms[key] = {
    signature: readSignature(sigDir, assetName),
    url: assetUrl(repo, tag, assetName),
  };
}

// 资产文件名与 tauri-action / tauri-bundler 的命名保持一致：
// - macOS `.app.tar.gz` 由 tauri-action 按 `Loom_<version>_<aarch64|x64>.app.tar.gz` 重命名；
// - Windows / Linux 资产沿用 Tauri CLI 的原始文件名。
function buildLatestJson({
  version,
  tag,
  repo,
  assets,
  sigDir,
  notes,
  pubDate,
}) {
  if (!SEMVER.test(version)) {
    throw new Error(`Version must be valid SemVer, got: ${version}`);
  }
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`Invalid repo, expected owner/name, got: ${repo}`);
  }

  const macArm = `Loom_${version}_aarch64.app.tar.gz`;
  const macIntel = `Loom_${version}_x64.app.tar.gz`;
  const winNsis = `Loom_${version}_x64-setup.exe`;
  const winMsi = `Loom_${version}_x64_en-US.msi`;
  const appImage = `Loom_${version}_amd64.AppImage`;
  const deb = `Loom_${version}_amd64.deb`;
  const rpm = `Loom-${version}-1.x86_64.rpm`;

  const platforms = {};
  addPlatform(platforms, assets, sigDir, repo, tag, "darwin-aarch64", macArm);
  addPlatform(
    platforms,
    assets,
    sigDir,
    repo,
    tag,
    "darwin-aarch64-app",
    macArm,
  );
  addPlatform(platforms, assets, sigDir, repo, tag, "darwin-x86_64", macIntel);
  addPlatform(
    platforms,
    assets,
    sigDir,
    repo,
    tag,
    "darwin-x86_64-app",
    macIntel,
  );
  addPlatform(
    platforms,
    assets,
    sigDir,
    repo,
    tag,
    "windows-x86_64-nsis",
    winNsis,
  );
  addPlatform(
    platforms,
    assets,
    sigDir,
    repo,
    tag,
    "windows-x86_64-msi",
    winMsi,
  );
  addPlatform(platforms, assets, sigDir, repo, tag, "windows-x86_64", winNsis);
  addPlatform(
    platforms,
    assets,
    sigDir,
    repo,
    tag,
    "linux-x86_64-appimage",
    appImage,
  );
  addPlatform(platforms, assets, sigDir, repo, tag, "linux-x86_64-deb", deb);
  addPlatform(platforms, assets, sigDir, repo, tag, "linux-x86_64-rpm", rpm);
  addPlatform(platforms, assets, sigDir, repo, tag, "linux-x86_64", appImage);

  return {
    version,
    notes: notes ?? `Loom ${version}`,
    pub_date: pubDate ?? new Date().toISOString(),
    platforms,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = requireValue(args.version, "version");
  const tag = requireValue(args.tag, "tag");
  const repo = requireValue(args.repo, "repo");
  const assetsPath = requireValue(args["assets-json"], "assets-json");
  const sigDir = requireValue(args["sig-dir"], "sig-dir");
  const output = requireValue(args.output, "output");
  const notes = args.notes ? String(args.notes) : undefined;
  const pubDate = args["pub-date"] ? String(args["pub-date"]) : undefined;

  const assets = JSON.parse(fs.readFileSync(assetsPath, "utf8"));
  if (!Array.isArray(assets)) {
    throw new Error("assets-json must contain an array of release assets");
  }

  const latest = buildLatestJson({
    version,
    tag,
    repo,
    assets,
    sigDir,
    notes,
    pubDate,
  });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(latest, null, 2)}\n`);
  process.stdout.write(`${output}\n`);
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

export { buildLatestJson };
