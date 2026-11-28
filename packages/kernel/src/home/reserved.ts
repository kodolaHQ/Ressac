import { lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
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

/** A readable widget.json in `folder` that does not declare the built-in `id`. Unparseable: not moved (its error tile). */
async function notBuiltin(folder: string, id: string): Promise<boolean> {
  if (!(await lstat(folder).catch(() => null))?.isDirectory()) return false;
  try {
    return (JSON.parse(await readWidgetText(folder, "widget.json", 1_000_000)) as { builtin?: unknown } | null)?.builtin !== id;
  } catch {
    return false;
  }
}

/**
 * Up to 0.1.29 the agent could write its own widget in journee/, agenda/ or mails/, folders now reserved for Ressac's
 * (read.ts): there it would be an error tile and block the built-in. Such a widget moves to the first free `<id>-N`, with
 * its data, state, grant, reads and place, so it keeps working. A widget.json that does not parse is left as is.
 * Runs at every start, before anything reads the home: a shipped Agenda or Mails whose `builtin` the agent dropped is
 * moved to `<id>-N` too. A journal in the widgets folder names the target until every step is done, so a move cut by a
 * crash is finished at the next start (each step is safe to redo). Returns the new ids.
 */
export async function freeReservedFolders(c: SpacePaths, widgetsFolder: string): Promise<string[]> {
  const moved: string[] = [];
  for (const id of BUILTIN_IDS) {
    const journal = join(widgetsFolder, `.moving-${id}`);
    const folder = join(c.widgets, id);
    let to = await readFile(journal, "utf8").catch(() => null);
    if (to === null || !new RegExp(`^${id}-\\d+$`).test(to)) {
      if (!(await notBuiltin(folder, id))) {
        await rm(journal, { force: true });
        continue;
      }
      let n = 2;
      while (existsSync(join(c.widgets, `${id}-${n}`)) || existsSync(join(widgetsFolder, `${id}-${n}`))) n++;
      to = `${id}-${n}`;
      await mkdir(widgetsFolder, { recursive: true });
      await writeAtomic(journal, to);
    } else if (!existsSync(join(c.widgets, to)) && !(await notBuiltin(folder, id))) {
      // A stale journal: its space move never happened and the folder is the built-in now (or gone); its state stays.
      await rm(journal, { force: true });
      continue;
    }
    if (await notBuiltin(folder, id)) await rename(folder, join(c.widgets, to)).catch(ignoreGone);
    if (!existsSync(join(widgetsFolder, to))) await rename(join(widgetsFolder, id), join(widgetsFolder, to)).catch(ignoreGone);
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
    await rm(journal, { force: true });
    moved.push(to);
  }
  return moved;
}
