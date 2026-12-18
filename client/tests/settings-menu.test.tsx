import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const checkAppUpdate = vi.fn();
const getAppUpdateState = vi.fn();
const installAppUpdate = vi.fn();

vi.mock("@/lib/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api")>(),
  checkAppUpdate: (...args: unknown[]) => checkAppUpdate(...args),
  getAppUpdateState: (...args: unknown[]) => getAppUpdateState(...args),
  installAppUpdate: (...args: unknown[]) => installAppUpdate(...args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { formatBuildVersion, SettingsMenu } from "@/components/SettingsMenu";
import type { AppUpdateCheckResult, BuildInfo } from "@/types/loom";

const buildInfo: BuildInfo = {
  packageVersion: "0.1.0",
  displayVersion: "0.1.0-dev",
  commitHash: "0e0252a",
  channel: "dev",
  onnxVersion: "1.23.2",
};

const availableResult: AppUpdateCheckResult = {
  status: "available",
  available: true,
  currentVersion: "0.1.0",
  version: "0.2.0",
  body: "Fixes and improvements.",
  date: "2026-12-17T00:00:00Z",
  reason: null,
};

function renderMenu(info: BuildInfo | null = buildInfo) {
  const handlers = {
    onShowAttributesChange: vi.fn(),
    onShowMinimapChange: vi.fn(),
    onProfileLabelCountChange: vi.fn(),
  };
  render(
    <SettingsMenu
      buildInfo={info}
      showAttributes={false}
      showMinimap={false}
      profileLabelCount={20}
      {...handlers}
    />,
  );
  return handlers;
}

function openSettings(): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  return screen.getByRole("dialog", { name: "设置" });
}

beforeEach(() => {
  checkAppUpdate.mockReset();
  getAppUpdateState.mockReset().mockResolvedValue(null);
  installAppUpdate.mockReset().mockResolvedValue(true);
});

describe("SettingsMenu About", () => {
  it("点击设置里的关于后显示 vx.y.z commit hash", () => {
    renderMenu();
    const dialog = openSettings();

    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));

    const aboutDialog = screen.getByRole("dialog", { name: "关于" });
    expect(within(aboutDialog).getByText("版本")).toBeVisible();
    expect(within(aboutDialog).getByText("v0.1.0 0e0252a")).toBeVisible();
  });

  it("关于页可以返回设置", () => {
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));

    fireEvent.click(screen.getByRole("button", { name: "返回设置" }));

    expect(screen.getByRole("dialog", { name: "设置" })).toBeVisible();
    expect(screen.getByText("显示缩略图")).toBeVisible();
  });

  it("检查到新版本后展示版本、说明并可安装", async () => {
    checkAppUpdate.mockResolvedValueOnce(availableResult);
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));

    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
    await waitFor(() => expect(checkAppUpdate).toHaveBeenCalledWith(true));
    expect(await screen.findByText("v0.2.0")).toBeVisible();
    expect(screen.getByText("Fixes and improvements.")).toBeVisible();
    expect(screen.getByText(/发现新版本/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "安装更新" }));
    await waitFor(() => expect(installAppUpdate).toHaveBeenCalledTimes(1));
  });

  it("已是最新版本时给出提示且不显示安装按钮", async () => {
    checkAppUpdate.mockResolvedValueOnce({
      ...availableResult,
      status: "upToDate",
      available: false,
      version: null,
    });
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));

    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

    expect(await screen.findByText("当前已是最新版本。")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "安装更新" }),
    ).not.toBeInTheDocument();
  });

  it("安装失败时展示错误并可重试", async () => {
    checkAppUpdate.mockResolvedValueOnce(availableResult);
    installAppUpdate.mockRejectedValueOnce(new Error("下载更新失败：网络错误"));
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));

    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
    await screen.findByText("v0.2.0");
    fireEvent.click(screen.getByRole("button", { name: "安装更新" }));

    expect(await screen.findByText(/下载更新失败/)).toBeVisible();
    expect(screen.getByRole("button", { name: "安装更新" })).toBeEnabled();
  });

  it("检查失败或开发构建不支持时展示原因", async () => {
    checkAppUpdate.mockResolvedValueOnce({
      ...availableResult,
      status: "unsupported",
      available: false,
      version: null,
      reason: null,
    });
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));

    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

    expect(await screen.findByText("开发构建不支持应用内更新。")).toBeVisible();
  });

  it("关闭后重新打开设置会回到设置页", () => {
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const reopened = openSettings();
    expect(within(reopened).getByText("显示缩略图")).toBeVisible();
  });

  it("检查更新调用失败时展示错误", async () => {
    checkAppUpdate.mockRejectedValueOnce(new Error("检查更新失败：网络错误"));
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));

    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

    expect(await screen.findByText("检查更新失败：网络错误")).toBeVisible();
    expect(screen.getByRole("button", { name: "检查更新" })).toBeEnabled();
  });

  it("打开关于页时恢复上次检查结果", async () => {
    getAppUpdateState.mockResolvedValueOnce(availableResult);
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));

    expect(await screen.findByText("v0.2.0")).toBeVisible();
  });

  it("版本信息尚未加载或缺少哈希时仍可展示", () => {
    renderMenu(null);
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));
    expect(screen.getByText("—")).toBeVisible();
  });
});

describe("formatBuildVersion", () => {
  it("展示 v 前缀的包版本和 commit 短哈希", () => {
    expect(formatBuildVersion(buildInfo)).toBe("v0.1.0 0e0252a");
  });

  it("不重复添加 v 前缀", () => {
    expect(formatBuildVersion({ ...buildInfo, packageVersion: "v0.1.0" })).toBe(
      "v0.1.0 0e0252a",
    );
  });

  it("缺少 commit 哈希时只展示版本号", () => {
    expect(formatBuildVersion({ ...buildInfo, commitHash: "unknown" })).toBe(
      "v0.1.0",
    );
    expect(formatBuildVersion({ ...buildInfo, commitHash: "  " })).toBe(
      "v0.1.0",
    );
  });

  it("尚未拿到构建信息时显示占位符", () => {
    expect(formatBuildVersion(null)).toBe("—");
  });
});
