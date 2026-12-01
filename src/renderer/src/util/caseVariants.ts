import { readdir, stat } from "node:fs/promises";
import * as path from "path";

/**
 * The files in `filePath`'s directory whose names match its name ignoring case, newest first.
 *
 * On a case-sensitive filesystem one file Windows sees as one can exist several times over:
 * Vortex writes `plugins.txt` while Skyrim under Proton writes `Plugins.txt`, and both stay.
 * The game then reads one and Vortex the other, and they drift apart. Always empty on Windows,
 * where the filesystem already treats them as one file.
 */
export async function caseVariants(filePath: string): Promise<string[]> {
  if (process.platform === "win32") {
    return [];
  }
  const dir = path.dirname(filePath);
  const wanted = path.basename(filePath).toLowerCase();
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const matches = entries.filter((entry) => entry.toLowerCase() === wanted);
  const dated = await Promise.all(
    matches.map(async (entry) => {
      const full = path.join(dir, entry);
      try {
        return { full, mtime: (await stat(full)).mtimeMs };
      } catch {
        // gone between readdir and stat
        return undefined;
      }
    }),
  );
  return dated
    .filter((entry): entry is { full: string; mtime: number } => entry !== undefined)
    .sort((lhs, rhs) => rhs.mtime - lhs.mtime)
    .map((entry) => entry.full);
}

/**
 * The path to read `filePath` from: whichever case variant on disk was written last, since that
 * is what the other program saw most recently. `filePath` itself when there is none.
 */
export async function readPathFor(filePath: string): Promise<string> {
  return (await caseVariants(filePath))[0] ?? filePath;
}

/**
 * The paths to write `filePath` to: every case variant on disk, so whichever one another program
 * reads holds the same content. `filePath` itself when there is none.
 */
export async function writePathsFor(filePath: string): Promise<string[]> {
  const variants = await caseVariants(filePath);
  return variants.length > 0 ? variants : [filePath];
}
