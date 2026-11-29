// Fork: covers the Linux-only "retry discovery once when Steam returned nothing" branch in
// GameModeManager.startQuickDiscovery. Kept apart from upstream's GameModeManager.test.ts so
// the two suites' mocks don't have to agree.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockQuickDiscovery } = vi.hoisted(() => ({
  mockQuickDiscovery: vi.fn(() => Promise.resolve([] as string[])),
}));

// util/Steam reads paths at import time and there is no ApplicationData here
vi.mock("../../util/getVortexPath", () => ({ default: vi.fn(() => "/tmp") }));

vi.mock("./util/discovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./util/discovery")>()),
  quickDiscovery: mockQuickDiscovery,
}));

vi.mock("./util/detected_games/detectedGames", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./util/detected_games/detectedGames")>()),
  requestDetectedGames: vi.fn(() => Promise.resolve()),
}));

import { GameModeManager } from "./GameModeManager";

function setPlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
}

function makeManager(discovered: Record<string, unknown>) {
  const manager = new GameModeManager({} as any, [], [], () => undefined);
  manager.attachToStore({
    getState: () => ({ settings: { gameMode: { discovered } } }),
    dispatch: vi.fn(),
  } as any);
  const reloadSpy = vi.spyOn(manager as any, "reloadStoreGames").mockResolvedValue(undefined);
  vi.spyOn(manager as any, "postDiscovery").mockImplementation(() => undefined);
  return { manager, reloadSpy };
}

/** Run discovery, then step past the 2s retry delay and let its chain settle. */
async function discoverAndWait(manager: GameModeManager) {
  await manager.startQuickDiscovery();
  await vi.advanceTimersByTimeAsync(3000);
}

describe("GameModeManager.startQuickDiscovery Linux retry (fork)", () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

  beforeEach(() => {
    vi.useFakeTimers();
    mockQuickDiscovery.mockClear();
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", realPlatform);
    vi.useRealTimers();
  });

  it("retries once on linux when discovery found no games", async () => {
    setPlatform("linux");
    const { manager, reloadSpy } = makeManager({});

    await discoverAndWait(manager);

    expect(reloadSpy).toHaveBeenCalledTimes(2);
    expect(mockQuickDiscovery).toHaveBeenCalledTimes(2);
  });

  it("does not retry on win32", async () => {
    setPlatform("win32");
    const { manager, reloadSpy } = makeManager({});

    await discoverAndWait(manager);

    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("does not retry on linux when a game was found", async () => {
    setPlatform("linux");
    const { manager, reloadSpy } = makeManager({
      skyrimse: { path: "/home/user/.steam/steamapps/common/Skyrim SE" },
    });

    await discoverAndWait(manager);

    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });
});
