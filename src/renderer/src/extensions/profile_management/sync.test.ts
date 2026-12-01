import * as nodeFs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { syncFromProfile, syncToProfile } from "./sync";

// Skyrim under Proton writes `Plugins.txt`, Vortex registers `plugins.txt`; on a case-sensitive
// filesystem those are two files, and a profile switch used to restore the profile's stale copy
// beside the one the game was using
describe.skipIf(process.platform === "win32")("profile sync with the game's own casing", () => {
  let gameDir: string;
  let profileDir: string;
  const registered = () => path.join(gameDir, "plugins.txt");
  const read = (filePath: string) => nodeFs.readFileSync(filePath, "latin1");

  beforeEach(() => {
    gameDir = nodeFs.mkdtempSync(path.join(os.tmpdir(), "profile-sync-game-"));
    profileDir = nodeFs.mkdtempSync(path.join(os.tmpdir(), "profile-sync-profile-"));
  });

  afterEach(() => {
    nodeFs.rmSync(gameDir, { recursive: true, force: true });
    nodeFs.rmSync(profileDir, { recursive: true, force: true });
  });

  it("saves the game's Plugins.txt into the profile when it is the only copy", async () => {
    nodeFs.writeFileSync(path.join(gameDir, "Plugins.txt"), "*Game.esp\r\n");
    const onError = vi.fn();

    await syncToProfile(profileDir, [registered()], onError);

    expect(read(path.join(profileDir, "plugins.txt"))).toBe("*Game.esp\r\n");
    expect(onError).not.toHaveBeenCalled();
  });

  it("saves the newer of two casings into the profile", async () => {
    const ours = path.join(gameDir, "plugins.txt");
    const theirs = path.join(gameDir, "Plugins.txt");
    nodeFs.writeFileSync(ours, "Stale.esp\r\n");
    nodeFs.writeFileSync(theirs, "*Game.esp\r\n");
    nodeFs.utimesSync(ours, new Date(2026, 0, 1), new Date(2026, 0, 1));
    nodeFs.utimesSync(theirs, new Date(2026, 0, 2), new Date(2026, 0, 2));

    await syncToProfile(profileDir, [registered()], vi.fn());

    expect(read(path.join(profileDir, "plugins.txt"))).toBe("*Game.esp\r\n");
  });

  it("restores the profile's copy into the game's casing instead of beside it", async () => {
    nodeFs.writeFileSync(path.join(gameDir, "Plugins.txt"), "*Old.esp\r\n");
    nodeFs.writeFileSync(path.join(profileDir, "plugins.txt"), "*Profile.esp\r\n");

    await syncFromProfile(profileDir, [registered()], vi.fn());

    expect(nodeFs.readdirSync(gameDir)).toEqual(["Plugins.txt"]);
    expect(read(path.join(gameDir, "Plugins.txt"))).toBe("*Profile.esp\r\n");
  });

  it("restores the profile's copy into every casing on disk", async () => {
    nodeFs.writeFileSync(path.join(gameDir, "plugins.txt"), "Stale.esp\r\n");
    nodeFs.writeFileSync(path.join(gameDir, "Plugins.txt"), "*Old.esp\r\n");
    nodeFs.writeFileSync(path.join(profileDir, "plugins.txt"), "*Profile.esp\r\n");

    await syncFromProfile(profileDir, [registered()], vi.fn());

    expect(read(path.join(gameDir, "plugins.txt"))).toBe("*Profile.esp\r\n");
    expect(read(path.join(gameDir, "Plugins.txt"))).toBe("*Profile.esp\r\n");
  });

  it("creates the registered name when no casing exists yet", async () => {
    nodeFs.writeFileSync(path.join(profileDir, "plugins.txt"), "*Profile.esp\r\n");

    await syncFromProfile(profileDir, [registered()], vi.fn());

    expect(nodeFs.readdirSync(gameDir)).toEqual(["plugins.txt"]);
  });
});
