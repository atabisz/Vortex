// Fork (Linux): deployment keys fold case, so two mods shipping one file under different
// casings get a single winner. See VORTEX-LINUX-MERGE-PLAYBOOK.md "deployment keys".
import { describe, expect } from "vitest";

import { test } from "../../test-utils/deploymentTest";
import type { Normalize } from "../../util/getNormalizeFunc";
import { deploymentNormalize } from "./modActivation";

/** what getNormalizeFunc returns for a case-sensitive folder such as ext4 */
const caseSensitive: Normalize = (input) => input;

describe("deploymentNormalize", () => {
  test("folds case on linux", () => {
    const normalize = deploymentNormalize(caseSensitive, "linux");
    expect(normalize("Meshes/Clutter/X.nif")).toBe(normalize("meshes/clutter/x.nif"));
  });

  test("leaves other platforms to the filesystem's normalizer", () => {
    expect(deploymentNormalize(caseSensitive, "win32")).toBe(caseSensitive);
  });

  /** both mods in one deployment, later mod last, as deployMods activates them */
  const deployBoth = async (makeDeployment: any, normalize: Normalize) => {
    const harness = makeDeployment({
      modName: "Lower",
      files: { "meshes/clutter/x.nif": "lower" },
      otherMods: { Upper: { "Meshes/Clutter/X.nif": "upper" } },
      normalize,
    });
    await harness.method.prepare(harness.gameDir, true, [], normalize);
    for (const name of ["Lower", "Upper"]) {
      await harness.method.activate(harness.modDir(name), name, "", new Set<string>());
    }
    return harness.method.finalize("skyrimse", harness.gameDir, harness.stagingDir);
  };

  test("gives case-variant files from two mods a single winner", async ({ makeDeployment }) => {
    const deployed = await deployBoth(makeDeployment, deploymentNormalize(caseSensitive, "linux"));

    expect(deployed.map((file) => file.source)).toEqual(["Upper"]);
  });

  test("a case-sensitive key deploys both, which is the bug", async ({ makeDeployment }) => {
    const deployed = await deployBoth(makeDeployment, caseSensitive);

    expect(deployed.map((file) => file.source).sort()).toEqual(["Lower", "Upper"]);
  });
});
