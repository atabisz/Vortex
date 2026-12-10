import { beforeEach, describe, expect, it, vi } from "vitest";

// Everything checkModRequirements reaches outside the requirement list is faked, so the
// test sees exactly what the check does with the requirements Nexus returns.
vi.mock("@/extensions/nexus_integration/util", () => ({
  nexusGamesProm: vi.fn(() => Promise.resolve([])),
  numericGameIdToDomainName: vi.fn(() => "skyrimspecialedition"),
}));
vi.mock("@/extensions/nexus_integration/util/UIDs", () => ({
  VORTEX_MOD_UID: "9856949944321",
  makeModUID: vi.fn(
    (repoInfo: { gameId: string; modId: string }) => `${repoInfo.gameId}-${repoInfo.modId}`,
  ),
}));
vi.mock("@/extensions/nexus_integration/util/convertGameId", () => ({
  nexusGameId: vi.fn(() => "skyrimspecialedition"),
}));
vi.mock("@/extensions/nexus_integration/selectors", () => ({
  isLoggedIn: vi.fn(() => true),
}));
vi.mock("@/extensions/profile_management/selectors", () => ({
  activeProfile: vi.fn(() => ({
    id: "p1",
    gameId: "skyrimse",
    modState: { lightened: { enabled: true } },
  })),
}));
vi.mock("@/extensions/gamemode_management/util/getGame", () => ({
  getGame: vi.fn(() => undefined),
}));
vi.mock("@/extensions/health_check/utils/shared/modDetails", () => ({
  getModDetails: vi.fn(() => Promise.resolve()),
}));
// Every required mod has exactly one main file, so nothing is dropped by that rule.
vi.mock("@/extensions/health_check/utils/modRequirements/modFiles", () => ({
  getModFilesWithCache: vi.fn((_api: unknown, _gameId: string, modId: number) =>
    Promise.resolve([{ fileId: modId * 10, name: `main ${modId}` }]),
  ),
}));

import type { IExtensionApi } from "@/types/IExtensionContext";

import { checkModRequirements } from "./modRequirementsCheck";

// Lightened Skyrim's Nexus requirements, as the API returned them on 2026-12-10.
const LIGHTENED_REQUIREMENTS = [
  { modId: "194279", modName: "Runtime File Resolver", gameId: "1704", notes: "" },
  { modId: "61734", modName: "Base Object Swapper VR", gameId: "1704", notes: "For VR 2.5.0+" },
  {
    modId: "59510",
    modName: "powerofthree's Tweaks VR",
    gameId: "1704",
    notes: "For VR (be sure this is always updated or you will crash in some conditions)",
  },
];

function makeApi(): IExtensionApi {
  const mod = {
    id: "lightened",
    type: "",
    state: "installed",
    attributes: {
      modId: 111475,
      source: "nexus",
      downloadGame: "skyrimse",
      name: "Lightened Skyrim",
    },
  };
  return {
    getState: () => ({
      persistent: { mods: { skyrimse: { lightened: mod } } },
      session: {},
    }),
    ext: {
      nexusGetModRequirements: vi.fn((uids: string[]) =>
        Promise.resolve(
          Object.fromEntries(
            uids.map((uid) => [
              uid,
              { nexusRequirements: { nodes: LIGHTENED_REQUIREMENTS, totalCount: 3 } },
            ]),
          ),
        ),
      ),
    },
  } as unknown as IExtensionApi;
}

describe("checkModRequirements on Skyrim SE", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports the flat-edition requirement and not the VR-only ones", async () => {
    const result = await checkModRequirements(makeApi());

    const missing = Object.values(result.metadata?.modRequirements ?? {}).flatMap(
      (entry) => entry.missingMods,
    );
    expect(missing.map((m) => m.modName)).toEqual(["Runtime File Resolver"]);
  });
});
