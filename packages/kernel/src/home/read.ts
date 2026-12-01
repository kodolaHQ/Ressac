import { say } from "../i18n.js";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { join, sep } from "node:path";
import type { SpacePaths } from "../paths.js";
import { readData, readWidgetState } from "./data.js";
import { parseResume, RESUME_MAX_BYTES } from "./resume.js";
import {
  DeclarationWidget,
  FreeLayout,
  FREE_WIDTH,
  FreePlacement,
  type HomeState,
  type WidgetRead,
  type WidgetResume,
} from "./schemas.js";

const ID_WIDGET = /^[a-z0-9-]+$/;
/** Ressac's own widgets: their folders hold them only, each declaring `builtin` equal to its id. */
export const BUILTIN_IDS: readonly string[] = ["journee", "agenda", "mails", "meteo-ressac", "flux"];

/** A file of the widget's folder, refusing a symbolic link that would leave it. */
async function realIn(folder: string, name: string): Promise<string> {
  const [root, real] = await Promise.all([realpath(folder), realpath(join(folder, name))]);
  if (!real.startsWith(root + sep)) throw new Error(`${name} sort du dossier du widget`);
  return real;
}

/** Reads a JSON of the workspace, refusing a symbolic link that would leave the widget's folder. */
async function readJsonIn(folder: string, name: string): Promise<unknown> {
  return JSON.parse(await readRegular(await realIn(folder, name), name));
}

/** Reads a regular file only: opened without blocking, so a FIFO the agent left there cannot hang the read, then checked on the open handle. */
async function readRegular(path: string, name: string, maxBytes?: number): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const s = await handle.stat();
    if (!s.isFile()) throw new Error(`${name} n'est pas un fichier`);
    if (maxBytes !== undefined && s.size > maxBytes) throw new Error(`${name} trop grand (plus de ${maxBytes} octets)`);
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/** A file of a widget's folder as text: no symbolic link out of the folder, a regular file only, at most `maxBytes`; throws otherwise. */
export async function readWidgetText(folder: string, name: string, maxBytes: number): Promise<string> {
  return readRegular(await realIn(folder, name), name, maxBytes);
}

/** resume.json, parsed and checked; null when there is none. Only a regular file is read, and its size is checked first. */
async function readResume(folder: string): Promise<WidgetResume> {
  try {
    return parseResume(await readRegular(await realIn(folder, "resume.json"), "resume.json", RESUME_MAX_BYTES));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return { errors: [(e as NodeJS.ErrnoException).code ? "resume.json illisible" : (e as Error).message] };
  }
}

async function readWidget(c: SpacePaths, widgetsFolder: string, id: string, locale: string, withData = true): Promise<WidgetRead> {
  const folder = join(c.widgets, id);
  let declaration: DeclarationWidget;
  try {
    declaration = DeclarationWidget.parse(await readJsonIn(folder, "widget.json"));
    // A builtin lives in the folder of its name, and those folders hold only it: no widget borrows another's rights.
    // An agent widget in agenda/ or mails/ would otherwise be harvested next to the connections' data.
    if (BUILTIN_IDS.includes(id) ? declaration.builtin !== id : declaration.builtin !== undefined) throw new Error(`dossier réservé aux widgets de Ressac : builtin « ${id} » attendu ici, et nulle part ailleurs`);
  } catch (e) {
    return { id, folder: folder, error: say(locale, "kernel-widget-invalid", { error: (e as Error).message }) };
  }
  let example: unknown | null = null;
  try {
    example = await readJsonIn(folder, "example.json");
  } catch {
    // example.json absent or damaged: no example.
  }
  const [data, state, resume] = await Promise.all([withData ? readData(widgetsFolder, id) : null, readWidgetState(widgetsFolder, id), readResume(folder)]);
  const hasWorkflow = existsSync(join(folder, "workflow.json"));
  return {
    id,
    folder: folder,
    declaration,
    state: state,
    data: data,
    example: example,
    resume,
    hasHarvest: hasWorkflow || existsSync(join(folder, "harvest.mjs")),
    hasWorkflow,
    hasDisplay: existsSync(join(folder, "display.html")),
  };
}

type Rectangle = { x: number; y: number; w: number; h: number };

const overlaps = (a: Rectangle, b: Rectangle) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const STEP_X = 8;
const STEP_Y = 8;

/**
 * The x values tried: 0, the right edge of each placed widget (a gap can start exactly there, off the 8 ‰ steps),
 * then the 8 ‰ steps and the last x flush with the edge.
 */
function freeXs(busy: Rectangle[], xMax: number): number[] {
  const xs = new Set<number>([0, xMax]);
  for (let x = STEP_X; x < xMax; x += STEP_X) xs.add(x);
  for (const o of busy) if (o.x + o.w <= xMax) xs.add(o.x + o.w);
  return [...xs].sort((a, b) => a - b);
}

/** First free spot in free units: the x values above, and for y 0, the bottoms of placed widgets, then the 8 px steps. */
function firstFreeSlot(busy: Rectangle[], w: number, h: number): { x: number; y: number } {
  const xMax = FREE_WIDTH - w;
  const xs = freeXs(busy, xMax);
  for (let y = 0; ; ) {
    for (const x of xs) {
      if (!busy.some((o) => overlaps(o, { x, y, w, h }))) return { x, y };
    }
    // A widget's bottom can fall between two steps (90 px high, y = 90): try it too.
    const bottom = busy.map((o) => o.y + o.h).filter((b) => b > y);
    y = bottom.length > 0 ? Math.min(y + STEP_Y, ...bottom) : y + STEP_Y;
  }
}

/**
 * Placements of layout.json in free units. Another version, a damaged file or an overlap gives []. `strict` (before a
 * write): only absent or damaged counts as empty; EMFILE, EACCES… throw, never reset the whole layout.
 */
export async function readFreeLayout(c: SpacePaths, strict = false): Promise<FreePlacement[]> {
  try {
    const available = FreeLayout.safeParse(JSON.parse(await readRegular(c.layout, "layout.json")));
    if (!available.success) return [];
    const { widgets } = available.data;
    if (widgets.some((a, i) => widgets.slice(i + 1).some((b) => overlaps(a, b)))) return [];
    return widgets;
  } catch (e) {
    if (strict && !(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return [];
  }
}

/**
 * Placement in free units: a valid wanted placement is kept, an unknown id or a
 * duplicate is ignored, and each missing widget is put at the first hole with no overlap.
 */
export function placeMissingFree(
  ids: readonly string[],
  wanted: readonly FreePlacement[],
  defaults: ReadonlyMap<string, { w: number; h: number }>,
): FreePlacement[] {
  const parses = wanted.flatMap((p) => {
    const v = FreePlacement.safeParse(p);
    return v.success ? [v.data] : [];
  });
  const kept: FreePlacement[] = [];
  const alreadySeen = new Set<string>();
  for (const p of parses) {
    if (!defaults.has(p.id) || alreadySeen.has(p.id)) continue;
    alreadySeen.add(p.id);
    if (!kept.some((r) => overlaps(r, p))) kept.push(p);
  }
  const toPlace = [...parses.map((p) => p.id), ...ids].filter((id, i, all) => defaults.has(id) && all.indexOf(id) === i && !kept.some((r) => r.id === id));
  for (const id of toPlace) {
    const old = parses.find((p) => p.id === id);
    const { w, h } = old ?? defaults.get(id)!;
    kept.push({ id, ...firstFreeSlot(kept, w, h), w, h });
  }
  return kept;
}

/** One widget of the home page, without reading the others (undefined: no such widget folder). */
export async function readOneWidget(c: SpacePaths, widgetsFolder: string, id: string, locale = "en"): Promise<WidgetRead | undefined> {
  // lstat, as readHome's readdir: a link named like a widget is not one.
  if (!ID_WIDGET.test(id) || !(await lstat(join(c.widgets, id)).then((s) => s.isDirectory(), () => false))) return undefined;
  return readWidget(c, widgetsFolder, id, locale);
}

/** Reads the home page. A broken widget is reported, it does not prevent reading the others. */
/** `withData` false: every `data` is null, for a caller that never shows it (a data.json is up to 2 MB to parse). */
export async function readHome(c: SpacePaths, widgetsFolder: string, locale = "en", withData = true): Promise<HomeState> {
  if (!existsSync(c.widgets)) return { widgets: [] };
  const ids = (await readdir(c.widgets, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && ID_WIDGET.test(e.name))
    .map((e) => e.name)
    .sort();
  return { widgets: await Promise.all(ids.map((id) => readWidget(c, widgetsFolder, id, locale, withData))) };
}
