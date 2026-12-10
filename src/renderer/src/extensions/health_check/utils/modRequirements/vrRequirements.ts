import type { VortexGameId } from "@vortex/shared";

/**
 * Games whose Nexus Mods page also hosts the mods for their VR edition: Skyrim VR
 * mods live on the Skyrim Special Edition page (Nexus game 1704), Fallout 4 VR mods
 * on the Fallout 4 page. A mod made for both editions lists both editions'
 * dependencies as Nexus requirements, side by side (SKSE64 and SKSEVR, Base Object
 * Swapper and Base Object Swapper VR), with the VR ones annotated "For VR only" in
 * free text. The requirement data carries nothing else that tells them apart.
 */
const GAMES_SHARING_A_PAGE_WITH_THEIR_VR_EDITION: ReadonlySet<string> = new Set([
  "skyrimse",
  "fallout4",
]);

const VR_WORD = /\bVR\b/;
// "Fallout 4" isn't here: VR-only Fallout mods are named "Fallout 4 VR ...".
const FLAT_EDITION_WORD = /\b(SE|SSE|AE|Special Edition|Anniversary|LE)\b/i;

/**
 * Whether a Nexus requirement names a mod that only exists for the VR edition, and so
 * cannot apply to the game being managed. Decided from the required mod's name: it
 * says "VR" as a word and names no flat edition ("Base Object Swapper VR", "Skyrim
 * Script Extender for VR (SKSEVR)", "VR Address Library for SKSEVR"). A mod built for
 * several editions ("Crash Logger SSE AE VR", "FlowerGirls SE and VR") stays a
 * requirement.
 *
 * The requirement's notes are deliberately not consulted: authors write "For VR, use
 * ..." against flat-edition requirements too, and skipping on the note would hide a
 * requirement the game does need.
 *
 * @param modName      The required mod's name, as the Nexus requirement gives it.
 * @param activeGameId The game being managed.
 */
export function isVrOnlyRequirement(
  modName: string | null | undefined,
  activeGameId: VortexGameId,
): boolean {
  if (!GAMES_SHARING_A_PAGE_WITH_THEIR_VR_EDITION.has(activeGameId)) {
    return false;
  }
  if (!modName) {
    return false;
  }
  return VR_WORD.test(modName) && !FLAT_EDITION_WORD.test(modName);
}
