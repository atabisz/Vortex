import * as nodeFs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writePathsFor } from "./caseVariants";

describe.skipIf(process.platform === "win32")("writePathsFor", () => {
  let dir: string;

  beforeEach(() => {
    dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), "local-gamesettings-"));
  });

  afterEach(() => {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  });

  it("targets the game's casing when it is the only copy", async () => {
    nodeFs.writeFileSync(path.join(dir, "Skyrim.INI"), "");

    expect(await writePathsFor(path.join(dir, "Skyrim.ini"))).toEqual([
      path.join(dir, "Skyrim.INI"),
    ]);
  });

  it("targets every casing on disk", async () => {
    nodeFs.writeFileSync(path.join(dir, "Skyrim.ini"), "");
    nodeFs.writeFileSync(path.join(dir, "Skyrim.INI"), "");

    expect((await writePathsFor(path.join(dir, "Skyrim.ini"))).sort()).toEqual(
      [path.join(dir, "Skyrim.INI"), path.join(dir, "Skyrim.ini")].sort(),
    );
  });

  it("targets the given name when nothing exists yet", async () => {
    expect(await writePathsFor(path.join(dir, "Skyrim.ini"))).toEqual([
      path.join(dir, "Skyrim.ini"),
    ]);
  });

  it("ignores files that only share a prefix", async () => {
    nodeFs.writeFileSync(path.join(dir, "Skyrim.ini.base"), "");

    expect(await writePathsFor(path.join(dir, "Skyrim.ini"))).toEqual([
      path.join(dir, "Skyrim.ini"),
    ]);
  });
});
