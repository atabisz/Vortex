import * as path from "path";

import * as fs from "../../../util/fs";
import { resolvePathCase } from "../../../util/resolvePathCase";

const PLUGIN_EXTENSIONS = [".esp", ".esl", ".esm"];

/**
 * Whether a file named in a plugin's LOOT requirements or incompatibilities is
 * present. A plugin counts when it is enabled; any other file counts when it
 * exists under the data directory.
 *
 * The data-directory lookup ignores case. The masterlist spells paths the way
 * the mod author did (`SKSE/Plugins/ConsoleUtilSSE.dll`), but on a
 * case-sensitive filesystem deployment reuses whatever casing is already on
 * disk, so the file can sit at `skse/plugins/ConsoleUtilSSE.dll`. The game
 * finds it either way, so a case-sensitive check reports a present
 * requirement as missing.
 *
 * @param dataPath       Absolute path of the game's data directory.
 * @param id             The file as LOOT names it, relative to `dataPath`.
 * @param enabledPlugins Ids of the enabled plugins.
 */
export async function requirementExists(
  dataPath: string,
  id: string,
  enabledPlugins: ReadonlySet<string>,
): Promise<boolean> {
  if (PLUGIN_EXTENSIONS.includes(path.extname(id))) {
    return enabledPlugins.has(id);
  }
  try {
    await fs.statAsync(await resolvePathCase(dataPath, id));
    return true;
  } catch {
    return false;
  }
}
