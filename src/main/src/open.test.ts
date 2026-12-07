<<<<<<< HEAD
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  shell: {
    openExternal: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(),
  },
}));

vi.mock("./ipc", () => ({
  betterIpcMain: {
    send: vi.fn(),
  },
}));

vi.mock("./logging", () => ({
  log: vi.fn(),
}));

import { BrowserWindow, shell } from "electron";

import { betterIpcMain } from "./ipc";
import { openUrl } from "./open";

// eslint-disable-next-line @typescript-eslint/unbound-method
const { getAllWindows } = BrowserWindow;
// eslint-disable-next-line @typescript-eslint/unbound-method
const { openExternal } = shell;
const { send: ipcSend } = betterIpcMain;

describe("openUrl", () => {
  const mockIsDestroyed = vi.fn().mockReturnValue(false);
  const mockWebContents = { id: 1 };
  const mockWindow = {
    isDestroyed: mockIsDestroyed,
    webContents: mockWebContents,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAllWindows).mockReturnValue([mockWindow] as unknown as ReturnType<
      typeof getAllWindows
    >);
  });

  it("pushes shell:openUrlFailed to all windows when openExternal rejects", async () => {
    vi.mocked(openExternal).mockRejectedValue(new Error("no browser"));

    openUrl(new URL("https://example.com"));
    await vi.waitFor(() => {
      expect(vi.mocked(ipcSend)).toHaveBeenCalledWith(
        mockWebContents,
        "shell:openUrlFailed",
        "https://example.com/",
      );
    });
  });

  it("does not push when openExternal resolves", async () => {
    vi.mocked(openExternal).mockResolvedValue();

    openUrl(new URL("https://example.com"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vi.mocked(ipcSend)).not.toHaveBeenCalled();
  });

  it("skips destroyed windows", async () => {
    vi.mocked(openExternal).mockRejectedValue(new Error("no browser"));
    mockIsDestroyed.mockReturnValue(true);

    openUrl(new URL("https://example.com"));
    await vi.waitFor(() => {
      expect(mockIsDestroyed).toHaveBeenCalled();
    });
    expect(vi.mocked(ipcSend)).not.toHaveBeenCalled();
=======
import { describe, expect, it, vi, beforeEach } from "vitest";

const openExternal = vi.fn((_url: string) => Promise.resolve());

vi.mock("electron", () => ({
  shell: { openExternal: (url: string) => openExternal(url) },
}));

vi.mock("./logging", () => ({ log: vi.fn() }));

import { openFile, openUrlString } from "./open";

describe("openUrlString", () => {
  beforeEach(() => openExternal.mockClear());

  it("opens a valid URL", () => {
    openUrlString("https://www.nexusmods.com/skyrimspecialedition/mods/1");

    expect(openExternal).toHaveBeenCalledWith(
      "https://www.nexusmods.com/skyrimspecialedition/mods/1",
    );
  });

  it("drops a value that isn't a URL instead of throwing", () => {
    expect(() => openUrlString("example.com")).not.toThrow();
    expect(openExternal).not.toHaveBeenCalled();
  });
});

describe("openFile", () => {
  beforeEach(() => openExternal.mockClear());

  it("opens a path through its file:// URL", () => {
    openFile("/games/skyrim");

    // Windows resolves the path onto the current drive, so match only the URL's shape.
    expect(openExternal).toHaveBeenCalledWith(
      expect.stringMatching(/^file:\/\/.*\/games\/skyrim$/),
    );
  });

  // An empty path would resolve to the working directory and open Vortex's own folder.
  it("drops an empty path", () => {
    openFile("");

    expect(openExternal).not.toHaveBeenCalled();
  });

  // The renderer can send whatever it has; a throw from an IPC listener would terminate Vortex.
  it("drops a missing path instead of throwing", () => {
    expect(() => openFile(undefined as unknown as string)).not.toThrow();
    expect(openExternal).not.toHaveBeenCalled();
>>>>>>> v2.12.0
  });
});
