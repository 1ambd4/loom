import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  formatBuildVersion,
  SettingsMenu,
} from "@/components/SettingsMenu";
import type { BuildInfo } from "@/types/loom";

const buildInfo: BuildInfo = {
  packageVersion: "0.1.0",
  displayVersion: "0.1.0-dev",
  commitHash: "0e0252a",
  channel: "dev",
  onnxVersion: "1.23.2",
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

  it("关闭后重新打开设置会回到设置页", () => {
    renderMenu();
    const dialog = openSettings();
    fireEvent.click(within(dialog).getByRole("button", { name: "关于" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const reopened = openSettings();
    expect(within(reopened).getByText("显示缩略图")).toBeVisible();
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
    expect(
      formatBuildVersion({ ...buildInfo, commitHash: "unknown" }),
    ).toBe("v0.1.0");
    expect(formatBuildVersion({ ...buildInfo, commitHash: "  " })).toBe(
      "v0.1.0",
    );
  });

  it("尚未拿到构建信息时显示占位符", () => {
    expect(formatBuildVersion(null)).toBe("—");
  });
});
