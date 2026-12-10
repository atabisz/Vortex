import { VortexGameId } from "@vortex/shared";
import { describe, expect, test } from "vitest";

import { isVrOnlyRequirement } from "./vrRequirements";

const skyrimse = VortexGameId("skyrimse");

describe("isVrOnlyRequirement", () => {
  // The requirements that installed VR mods into a Skyrim SE loadout, verbatim from Nexus.
  test.each([
    "Skyrim Script Extender for VR (SKSEVR)",
    "VR Address Library for SKSEVR",
    "Base Object Swapper VR",
    "powerofthree's Tweaks VR",
  ])("skips %s for Skyrim SE", (name) => {
    expect(isVrOnlyRequirement(name, skyrimse)).toBe(true);
  });

  test.each([
    "Skyrim Script Extender (SKSE64)",
    "Address Library for SKSE Plugins",
    "Crash Logger SSE AE VR - PDB support",
    "FlowerGirls SE and VR",
    "Base Object Swapper",
    "SKSEVR-like name without the word",
    "Survival Mode Improved - SKSE",
  ])("keeps %s for Skyrim SE", (name) => {
    expect(isVrOnlyRequirement(name, skyrimse)).toBe(false);
  });

  test("keeps VR requirements when managing the VR edition", () => {
    expect(isVrOnlyRequirement("Base Object Swapper VR", VortexGameId("skyrimvr"))).toBe(false);
  });

  test("applies to Fallout 4, whose page also hosts Fallout 4 VR mods", () => {
    expect(isVrOnlyRequirement("Fallout 4 VR Address Library", VortexGameId("fallout4"))).toBe(
      true,
    );
    expect(isVrOnlyRequirement("Fallout 4 Script Extender (F4SE)", VortexGameId("fallout4"))).toBe(
      false,
    );
  });

  test("leaves games without a VR twin alone", () => {
    expect(isVrOnlyRequirement("Some Mod VR", VortexGameId("stardewvalley"))).toBe(false);
  });

  test("keeps a requirement with no name", () => {
    expect(isVrOnlyRequirement(undefined, skyrimse)).toBe(false);
    expect(isVrOnlyRequirement("", skyrimse)).toBe(false);
  });
});
