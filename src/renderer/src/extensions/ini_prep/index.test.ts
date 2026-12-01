import * as nodeFs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const paths = vi.hoisted(() => ({ ini: "" }));

// one game ini, in a per-test temp dir
vi.mock("./gameSupport", () => ({
  iniFiles: () => Promise.resolve([paths.ini]),
  iniFormat: () => "winapi",
}));

vi.mock("../../util/selectors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  installPathForGame: () => "/unused",
}));

// the real module builds a Steam instance on import, which needs Vortex's app paths
vi.mock("../../util/Steam", () => ({
  default: { allGames: () => Promise.resolve([]) },
}));

import type { IDiscoveryResult } from "../gamemode_management/types/IDiscoveryResult";
import { ensureIniBackups, purgeChanges } from "./index";

const t = ((input: string) => input) as never;
const discovery = { path: "/game" } as IDiscoveryResult;

// Skyrim SE under Proton left `Skyrim.INI` beside the `Skyrim.ini` Vortex registers; on a
// case-sensitive filesystem the purge wrote only the registered name and the backups read only
// it. The bake is not covered: it doesn't run off Windows (genIniFormat)
describe.skipIf(process.platform === "win32")("ini files under the game's own casing", () => {
  let dir: string;
  const read = (name: string) => nodeFs.readFileSync(path.join(dir, name), "utf8");
  const casings = () =>
    nodeFs
      .readdirSync(dir)
      .filter((name) => /^skyrim\.ini$/i.test(name))
      .sort();

  beforeEach(() => {
    dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), "ini-prep-"));
    paths.ini = path.join(dir, "Skyrim.ini");
  });

  afterEach(() => {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  });

  it("backs up the game's Skyrim.INI when it is the only copy", async () => {
    nodeFs.writeFileSync(path.join(dir, "Skyrim.INI"), "[General]\r\nsLanguage=ENGLISH\r\n");

    await ensureIniBackups(t, "skyrimse", discovery);

    expect(read("Skyrim.ini.base")).toContain("sLanguage=ENGLISH");
    expect(read("Skyrim.ini.baked")).toContain("sLanguage=ENGLISH");
  });

  it("restores the base into every casing on disk when purging", async () => {
    nodeFs.writeFileSync(path.join(dir, "Skyrim.ini"), "[General]\r\nsTweak=1\r\n");
    nodeFs.writeFileSync(path.join(dir, "Skyrim.INI"), "[General]\r\nsTweak=1\r\n");
    nodeFs.writeFileSync(path.join(dir, "Skyrim.ini.base"), "[General]\r\nsLanguage=ENGLISH\r\n");

    await purgeChanges(t, "skyrimse", discovery);

    expect(read("Skyrim.ini")).not.toContain("sTweak");
    expect(read("Skyrim.INI")).not.toContain("sTweak");
  });

  it("purges into the game's Skyrim.INI rather than creating Skyrim.ini beside it", async () => {
    nodeFs.writeFileSync(path.join(dir, "Skyrim.INI"), "[General]\r\nsTweak=1\r\n");
    nodeFs.writeFileSync(path.join(dir, "Skyrim.ini.base"), "[General]\r\nsLanguage=ENGLISH\r\n");

    await purgeChanges(t, "skyrimse", discovery);

    expect(casings()).toEqual(["Skyrim.INI"]);
    expect(read("Skyrim.INI")).not.toContain("sTweak");
  });
});
