import { lstat, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SpacePaths } from "../paths.js";
import { queued, writeAtomic } from "../workflows/executions.js";
import { giveGrant, readGrants, removeGrant } from "../widgets/grants.js";
import { approveReads, readReads, removeReads } from "../widgets/reads.js";
import { BUILTIN_IDS, readFreeLayout, readWidgetText } from "./read.js";

const ignoreGone = (e: NodeJS.ErrnoException) => {
  if (e.code !== "ENOENT") throw e;
};

/**
 * Up to 0.1.29 the agent could write its own widget in journee/, agenda/ or mails/, folders now reserved for Ressac's
 * (read.ts): there it would be an error tile and block the built-in. Such a widget moves to the first free `<id>-N`, with
 * its data, state, grant, reads and place, so it keeps working. A widget.json that does not parse is left as is.
 * Run at the host's start, before anything reads the home. Returns the new ids.
 */
export async function freeReservedFolders(c: SpacePaths, widgetsFolder: string): Promise<string[]> {
  const moved: string[] = [];
  for (const id of BUILTIN_IDS) {
    const folder = join(c.widgets, id);
    if (!(await lstat(folder).catch(() => null))?.isDirectory()) continue;
    let builtin: unknown;
    try {
      builtin = (JSON.parse(await readWidgetText(folder, "widget.json", 1_000_000)) as { builtin?: unknown } | null)?.builtin;
    } catch {
      continue;
    }
    if (builtin === id) continue;
    let n = 2;
    while (existsSync(join(c.widgets, `${id}-${n}`)) || existsSync(join(widgetsFolder, `${id}-${n}`))) n++;
    const to = `${id}-${n}`;
    // The space's folder first: a run racing this one finds it gone and leaves the rest to the first.
    try {
      await rename(folder, join(c.widgets, to));
    } catch (e) {
      ignoreGone(e as NodeJS.ErrnoException);
      continue;
    }
    await rename(join(widgetsFolder, id), join(widgetsFolder, to)).catch(ignoreGone);
    const grant = (await readGrants(widgetsFolder))[id];
    if (grant) {
      await giveGrant(widgetsFolder, to, grant);
      await removeGrant(widgetsFolder, id);
    }
    const reads = (await readReads(widgetsFolder))[id];
    if (reads) {
      await approveReads(widgetsFolder, to, reads);
      await removeReads(widgetsFolder, id);
    }
    await queued(c.layout, async () => {
      const layout = await readFreeLayout(c, true);
      if (layout.some((p) => p.id === id)) {
        await writeAtomic(c.layout, JSON.stringify({ version: 3, widgets: layout.map((p) => (p.id === id ? { ...p, id: to } : p)) }, null, 2));
      }
    });
    moved.push(to);
  }
  return moved;
}
