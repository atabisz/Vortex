import * as nodeFs from "node:fs";
import * as path from "node:path";

import { expect, vi } from "vitest";

import { makeDeployedFile } from "../../test-utils/builders";
import { test } from "../../test-utils/deploymentTest";
import { writeInto } from "../../test-utils/tempDir";
import { BACKUP_TAG, type IDeployment } from "./LinkingDeployment";
import type { IDeployedFile, IDeploymentMethod } from "./types/IDeploymentMethod";
import { deployedFilePath } from "./util/deployedFilePath";

/** The private members of LinkingActivator this exercises directly. */
interface ILinkingInternals {
  context: { previousDeployment: IDeployment };
  unlinkChanged: (
    keys: string[],
    installationPath: string,
    dataPath: string,
    onError: (file: IDeployedFile | undefined, err: unknown) => void,
  ) => Promise<string[]>;
}

const internals = (method: IDeploymentMethod): ILinkingInternals =>
  method as unknown as ILinkingInternals;

const FILES = {
  "CrashLogger.ini": "[Debug]",
  "BugFixesSSE.log": "log line",
  "po3_Tweaks.ini": "[General]",
  "ActorLimitFix.log": "log line",
  "SkyUI_SE.esp": "esp data",
};

test("reports a file deleted from staging for each mod that deploys it into its subfolder", async ({
  makeDeployment,
}) => {
  const h = makeDeployment({ files: {} });
  const deployed = ["AAA-mod-a", "AAB-mod-b"].map((target) =>
    makeDeployedFile({ relPath: "ModInfo.xml", source: target, target }),
  );
  for (const file of deployed) {
    await writeInto(deployedFilePath(h.gameDir, file.target, ""), file.relPath);
  }

  const changes = await h.method.externalChanges("skyrimse", h.stagingDir, h.gameDir, deployed);

  const reported = changes
    .map((change) => [change.changeType, change.target])
    .sort(([, lhs], [, rhs]) => lhs.localeCompare(rhs));
  expect(reported).toEqual([
    ["srcdeleted", "AAA-mod-a"],
    ["srcdeleted", "AAB-mod-b"],
  ]);
});

test("keeps every file whose unlink succeeded in the re-link list", async ({ makeDeployment }) => {
  const h = makeDeployment({ files: FILES });
  await h.method.prepare(h.gameDir, false, h.manifest(), h.normalize);

  const activator = internals(h.method);
  const keys: string[] = Object.keys(activator.context.previousDeployment);

  // removeDeployedFile rejects for a key with no previous deployment; the rest unlink
  // nothing, which counts as success
  const failing = [keys[1], keys[3]];
  for (const key of failing) {
    delete activator.context.previousDeployment[key];
  }

  const relink = await activator.unlinkChanged(
    keys.slice(),
    h.stagingDir,
    h.gameDir,
    () => undefined,
  );

  expect(relink).toEqual(keys.filter((key) => !failing.includes(key)));
});

const SHARED = "d3d9.dll";
const twoTypesSharingAGameFile = {
  files: { [SHARED]: "enb" },
  modName: "Enb",
  otherMods: { Dinput: { [SHARED]: "dinput" } },
};

test("a second mod type deploying over a game file keeps the game's original backup", async ({
  makeDeployment,
}) => {
  const h = makeDeployment(twoTypesSharingAGameFile);
  nodeFs.writeFileSync(h.inGame(SHARED), "original");
  await h.deployMod("Dinput");

  await h.deployMod("Enb");

  expect(nodeFs.readFileSync(h.inGame(`${SHARED}${BACKUP_TAG}`), "utf8")).toBe("original");
  expect(nodeFs.readFileSync(h.inGame(SHARED), "utf8")).toBe("dinput");
});

test("disabling a mod type that could not back up a game file leaves the other type's file and the backup", async ({
  makeDeployment,
}) => {
  const h = makeDeployment(twoTypesSharingAGameFile);
  nodeFs.writeFileSync(h.inGame(SHARED), "original");
  await h.deployMod("Dinput");
  const enbManifest = await h.deployMod("Enb");

  await h.method.prepare(h.gameDir, true, enbManifest, h.normalize);
  await h.method.finalize("skyrimse", h.gameDir, h.stagingDir);

  expect(nodeFs.readFileSync(h.inGame(SHARED), "utf8")).toBe("dinput");
  expect(nodeFs.readFileSync(h.inGame(`${SHARED}${BACKUP_TAG}`), "utf8")).toBe("original");
});

test("removes the folders a deployment emptied before the deployment completes", async ({
  makeDeployment,
}) => {
  const h = makeDeployment({ files: { "SKSE/Plugins/po3_Tweaks.ini": "[General]" } });
  await h.deploy();

  // a full deployment with the mod disabled: nothing is activated
  await h.method.prepare(h.gameDir, true, h.manifest(), h.normalize);
  await h.method.finalize("skyrimse", h.gameDir, h.stagingDir);

  expect(nodeFs.existsSync(h.inGame("SKSE"))).toBe(false);
});

test("the purge cleanup visits each game folder once, however deep the tree", async ({
  makeDeployment,
}) => {
  const deep = "meshes/a/b/c/d/e/f/g/deep.nif";
  const h = makeDeployment({
    files: { [deep]: "mesh", "SKSE/Plugins/po3_Tweaks.ini": "[General]" },
  });
  await h.deploy();
  const folders = new Set([h.gameDir]);
  for (const relPath of [deep, "SKSE/Plugins/po3_Tweaks.ini"]) {
    for (let dir = path.dirname(relPath); dir !== "."; dir = path.dirname(dir)) {
      folders.add(h.inGame(dir));
    }
  }
  const visits = vi.spyOn(h.method as unknown as { postLinkPurge: () => unknown }, "postLinkPurge");

  await h.method.purge(h.stagingDir, h.gameDir, "skyrimse");

  // a walk that descends past the folder it lists revisits each folder 2^(depth-1) times
  const visited = visits.mock.calls.map(([dir]) => dir as unknown as string);
  expect(visited.sort()).toEqual([...folders].sort());
  expect(nodeFs.existsSync(h.inGame("meshes"))).toBe(false);
  expect(nodeFs.existsSync(h.inGame("SKSE"))).toBe(false);
});

test("files naming one new folder in different cases deploy into a single folder", async ({
  makeDeployment,
}) => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 20; i++) {
    files[`meshes/${i % 2 === 0 ? "LoadScreenArt" : "loadscreenart"}/screen${i}.nif`] = "mesh";
  }
  const h = makeDeployment({ files });

  await h.deploy();

  // a folder created mid-deployment must be found by the files deployed after it
  const folders = nodeFs
    .readdirSync(h.inGame("meshes"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  expect(folders).toHaveLength(1);
  expect(
    nodeFs.readdirSync(h.inGame(`meshes/${folders[0]}`)).filter((name) => name.endsWith(".nif")),
  ).toHaveLength(20);
});
