import { readdir } from "node:fs/promises";
import * as path from "path";

/**
 * The paths to write `filePath` to: every file in its directory whose name matches ignoring case,
 * or `filePath` itself when there is none.
 *
 * On a case-sensitive filesystem the game under Proton can keep its own casing of an ini
 * (`Skyrim.INI`) beside the one Vortex names (`Skyrim.ini`); writing only ours leaves the game
 * reading stale settings. Always `[filePath]` on Windows. Core Vortex has the same helper in
 * `src/renderer/src/util/caseVariants.ts`; this extension builds against the public api, which
 * doesn't export it.
 */
export async function writePathsFor(filePath: string): Promise<string[]> {
  if (process.platform === "win32") {
    return [filePath];
  }
  const dir = path.dirname(filePath);
  const wanted = path.basename(filePath).toLowerCase();
  try {
    const matches = (await readdir(dir)).filter((entry) => entry.toLowerCase() === wanted);
    return matches.length > 0 ? matches.map((entry) => path.join(dir, entry)) : [filePath];
  } catch {
    return [filePath];
  }
}
