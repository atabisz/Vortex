import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import * as path from "path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { requirementExists } from "./requirementExists";

describe("requirementExists", () => {
  let dataPath: string;

  beforeEach(async () => {
    dataPath = await mkdtemp(path.join(tmpdir(), "vortex-req-"));
  });

  afterEach(async () => {
    await rm(dataPath, { recursive: true, force: true });
  });

  const deploy = async (relPath: string) => {
    await mkdir(path.join(dataPath, path.dirname(relPath)), { recursive: true });
    await writeFile(path.join(dataPath, relPath), "");
  };

  test.runIf(process.platform !== "win32")(
    "finds a DLL deployed under a lowercase folder when LOOT names it in mixed case",
    async () => {
      await deploy("skse/plugins/ConsoleUtilSSE.dll");

      await expect(
        requirementExists(dataPath, "SKSE/Plugins/ConsoleUtilSSE.dll", new Set()),
      ).resolves.toBe(true);
    },
  );

  test("finds a file deployed in the casing LOOT names", async () => {
    await deploy("SKSE/Plugins/po3_PapyrusExtender.dll");

    await expect(
      requirementExists(dataPath, "SKSE/Plugins/po3_PapyrusExtender.dll", new Set()),
    ).resolves.toBe(true);
  });

  test("reports a file that is not deployed as missing", async () => {
    await deploy("skse/plugins/Other.dll");

    await expect(
      requirementExists(dataPath, "SKSE/Plugins/ConsoleUtilSSE.dll", new Set()),
    ).resolves.toBe(false);
  });

  test("counts a plugin only when it is enabled, not when it is on disk", async () => {
    await deploy("Required.esp");

    await expect(requirementExists(dataPath, "required.esp", new Set())).resolves.toBe(false);
    await expect(
      requirementExists(dataPath, "required.esp", new Set(["required.esp"])),
    ).resolves.toBe(true);
  });
});
