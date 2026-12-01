import { lstat, mkdir, readdir, readFile, rename } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  changeWidgetState,
  showsData,
  sourcesKey,
  composeJournee,
  inFolder,
  localDay,
  readOneWidget,
  readWidgetState,
  resolveResume,
  writeEntries,
  type JourneePeriod,
  type JourneeSource,
  ID_EXECUTION,
  readFreeLayout,
  readRun,
  listRuns,
  placeMissingFree,
  FreePlacement,
  freeSizes,
  type SpacePaths,
  type HomeState,
  type Execution,
  type ResumeExecution,
  type Journee,
  type WidgetState,
  queued,
  writeAtomic,
  DEFAULT_TEMPLATES,
  languagesOf,
  readWidgetText,
  say,
  BROWSER_HOME_MARKER,
  BUILTIN_IDS,
  localWriterFailure,
  invalidWorkflowError,
} from "../../../packages/kernel/src/index.ts";
import type { ShownWidget, Wire } from "../shared/api.ts";
import { JOURNEE_ID } from "../shared/journee.ts";
export { JOURNEE_ID };
import { usesKit } from "../shared/kit-usage.ts";
import type { SourceSettings } from "./home-sources.ts";

// The home page's widgets: free placement (version 3).

const ID_WIDGET = /^[a-z0-9-]+$/;
/** The frame's URL: the sanitized copy that the sidebar writes, dated with the source's mtime (a new mtime reloads). */
function displayUrl(id: string, mtime: number): string {
  return `resource://ressac-widget-${id}/display-${mtime}.html`;
}
/** Size given to an unreadable widget (without declaration), so that it keeps a place and shows its error. */
const UNREADABLE_WIDGET_SIZE = { w: 4, h: 2 };

/**
 * What the UI displays: each widget in its place, with its data, its example and its state. `placements`: what
 * layout.json says; absent widgets are placed in the first gap; hidden ones (`hiddenIds`) come last, never laid out. `mtimes`: date of display.html per widget,
 * to force the frame to reload when the agent rewrites it.
 */
export function toShownWidgets(o: {
  state: HomeState;
  placements: FreePlacement[];
  mtimes: Record<string, number>;
  /** The host's clock, for the « Votre journée » tile. */
  now?: Date;
  /** Agenda and Mails as the open space shows them (connections.ts's connectionsView). */
  connections?: Record<string, { profile: string | null; empty: boolean }>;
  /** Météo's place and Flux's feeds (home-sources.ts's sourcesView). */
  sources?: SourceSettings;
  /** Widgets written before the style kit (oldStyleIds). */
  oldStyle?: ReadonlySet<string>;
  /** The UI's, for the times in the tile's sentences. */
  locale?: string;
}): { widgets: ShownWidget[] } {
  const now = o.now ?? new Date();
  const defaults = new Map(o.state.widgets.map((w) => [w.id, freeSizes("declaration" in w ? w.declaration.sizes.default : UNREADABLE_WIDGET_SIZE)] as const));
  const { sources, resumeErrors, declared } = journeeSources(o.state, now, o.locale);
  const feeding = feedingIds(o.state, sources);
  const hidden = hiddenAmong(o.state, feeding);
  // A hidden widget gets no place, and its stale layout entry reserves none.
  const laid = placeMissingFree(
    o.state.widgets.map((w) => w.id).filter((id) => !hidden.has(id)),
    o.placements.filter((p) => !hidden.has(p.id)),
    defaults,
  );
  // Only while something is hidden: a gap the user left on a home without hidden widgets stays.
  const placements = hidden.size > 0 ? collapseEmptyBands(laid) : laid;
  const hiddenPlacements = [...hidden].sort().map((id) => ({ id, x: 0, y: 0, ...defaults.get(id)! }));
  // Tile order: shown ones in home order (top to bottom, then left to right), then hidden ones by id.
  const order = [...[...placements].sort((a, b) => a.y - b.y || a.x - b.x).map((p) => p.id), ...hiddenPlacements.map((p) => p.id)];
  for (const src of sources) src.order = order.indexOf(src.id);
  const widgets = [...placements, ...hiddenPlacements].flatMap((placement): ShownWidget[] => {
    const w = o.state.widgets.find((x) => x.id === placement.id);
    if (!w) return [];
    if ("error" in w) return [{ id: w.id, error: w.error, placement }];
    const builtin = w.declaration.builtin === "journee";
    const resumeError = resumeErrors.get(w.id);
    return [
      {
        id: w.id,
        name: w.declaration.name,
        placement,
        ...(hidden.has(w.id) ? { hidden: true as const } : {}),
        canHide: feeding.has(w.id),
        ...(localWriterFailure(w.state.status === "error" ? w.state.error : w.state.warning) ? { writerDown: true as const } : {}),
        ...(w.state.status === "error" && invalidWorkflowError(w.state) ? { invalidWorkflow: true as const } : {}),
        sizes: w.declaration.sizes,
        // The tile is drawn by Ressac: a display.html the agent put in its folder is never served.
        src: w.hasDisplay && !builtin ? displayUrl(w.id, o.mtimes[w.id] ?? 0) : null,
        data: w.data,
        example: w.example,
        state: w.state,
        account: w.declaration.sources.account,
        public: w.declaration.sources.public,
        web: w.declaration.sources.web,
        hasHarvest: w.hasHarvest,
        hours: w.declaration.harvest?.hours ?? [],
        minutes: w.declaration.harvest?.minutes ?? null,
        showData: showsData(w),
        ...(resumeError === undefined ? {} : { resumeError }),
        ...(builtin ? { journee: tileModel(sources, declared, w.state, now) } : {}),
        ...(o.connections?.[w.id] ? { connections: o.connections[w.id] } : {}),
        ...(w.id === "meteo-ressac" && o.sources?.["meteo-ressac"] ? { meteo: o.sources["meteo-ressac"] } : {}),
        ...(w.id === "flux" && o.sources?.flux ? { flux: o.sources.flux } : {}),
        ...(o.oldStyle?.has(w.id) ? { oldStyle: true as const } : {}),
      },
    ];
  });
  return { widgets };
}

/** A display larger than this is not judged (never offered for the new style). */
const DISPLAY_CHECK_MAX_BYTES = 1_048_576;

/**
 * Widgets written before the style kit: valid, not the tile, with a display.html that uses no `r-*` class nor `--r-*`
 * token. The display is the agent's file: read confined to its folder, regular, bounded; an unreadable one is not counted.
 */
export async function oldStyleIds(state: HomeState): Promise<Set<string>> {
  const ids = await Promise.all(
    state.widgets.map(async (w) => {
      if ("error" in w || !w.hasDisplay || w.declaration.builtin === "journee") return null;
      const html = await readWidgetText(w.folder, "display.html", DISPLAY_CHECK_MAX_BYTES).catch(() => null);
      return html !== null && !usesKit(html) ? w.id : null;
    }),
  );
  return new Set(ids.filter((id) => id !== null));
}

/** « Demander à l'agent »: the user's request to redo these widgets' displays with the kit. */
export const migrationPrompt = (ids: readonly string[], locale: string): string => say(locale, "host-widgets-migrate", { ids: ids.join(", ") });

/** « Plus tard » on the « nouveau style » offer: the browser's own state, in its data folder, outside the agent's workspace. */
const migrationFile = (dataDir: string) => join(dataDir, "home-migration-dismissed");
export const migrationDismissed = (dataDir: string): Promise<boolean> => lstat(migrationFile(dataDir)).then(() => true, () => false);
export const dismissMigration = (dataDir: string): Promise<void> => writeAtomic(migrationFile(dataDir), "");

/** The tile's invitation rows (Agenda, Mails, Flux) the user hid with their cross: browser state, next to the one above. */
export const INVITATIONS = ["agenda", "mails", "flux"] as const;
export type Invitation = (typeof INVITATIONS)[number];
const invitesFile = (dataDir: string) => join(dataDir, "home-invites-dismissed");
export const invitesDismissed = (dataDir: string): Promise<Invitation[]> =>
  readFile(invitesFile(dataDir), "utf8")
    .then((t) => {
      const a: unknown = JSON.parse(t);
      return INVITATIONS.filter((k) => Array.isArray(a) && (a as unknown[]).includes(k));
    })
    // Missing or unreadable: none hidden.
    .catch(() => []);
/** `kind` is the UI's: anything else is ignored. In series: two quick crosses both stay. */
export const dismissInvite = (dataDir: string, kind: unknown): Promise<void> =>
  queued(invitesFile(dataDir), async () => {
    if (!INVITATIONS.includes(kind as Invitation)) return;
    const now = await invitesDismissed(dataDir);
    if (!now.includes(kind as Invitation)) await writeAtomic(invitesFile(dataDir), JSON.stringify([...now, kind]));
  });

/**
 * Display only: the horizontal bands where no widget sits are removed (the top one included), each widget moving up
 * by the height removed above it. Bands are merged spans, so a widget's span is never cut and none comes to overlap.
 */
function collapseEmptyBands(placements: FreePlacement[]): FreePlacement[] {
  const bands: Array<{ start: number; removed: number }> = [];
  let end = 0;
  let removed = 0;
  for (const p of [...placements].sort((a, b) => a.y - b.y)) {
    if (bands.length === 0 || p.y > end) {
      removed += p.y - end;
      bands.push({ start: p.y, removed });
    }
    end = Math.max(end, p.y + p.h);
  }
  return placements.map((p) => ({ ...p, y: p.y - bands.findLast((b) => b.start <= p.y)!.removed }));
}

/**
 * Widgets that could be hidden: not the tile (Agenda and Mails included), the tile is on this home, and they really are one of its sources (a
 * resolved summary on data or example). One without data or with a failing summary stays on the grid: never lost.
 */
function feedingIds(state: HomeState, sources: JourneeSource[]): Set<string> {
  if (!state.widgets.some((t) => !("error" in t) && t.declaration.builtin === "journee")) return new Set();
  // A source that brings nothing to the tile could not be reached there: it stays on the grid.
  const inTile = new Set(sources.filter((s) => Object.values(s.items).some((v) => Array.isArray(v) && v.length > 0)).map((s) => s.id));
  // An unconnected Agenda or Mails, a Météo without its city or a Flux without feeds brings nothing either: the tile
  // asks for them, or the home menu offers them back (« Ajouter … »).
  for (const w of state.widgets) if (!("error" in w) && UNCONNECTED_HIDES.has(w.id) && w.declaration.builtin === w.id && w.data === null && w.example === null) inTile.add(w.id);
  // One that needs the user (a grant, the lab, an invalid workflow.json) shows it on its grid card only, so it is never hidden. A
  // failed update stays under the tile: its « pas à jour » pill says it at the top of the home, not a card popping up below.
  return new Set(state.widgets.filter((w) => !("error" in w) && w.declaration.builtin !== "journee" && inTile.has(w.id) && !NEEDS_USER.has(w.state.status) && !invalidWorkflowError(w.state)).map((w) => w.id));
}

const UNCONNECTED_HIDES: ReadonlySet<string> = new Set(["agenda", "mails", "meteo-ressac", "flux"]);
const NEEDS_USER: ReadonlySet<WidgetState["status"]> = new Set(["grant-required", "lab-required"]);

/** Widgets kept off the grid: they feed the tile and the user has not asked to see them (`onHome`). */
export function hiddenIds(state: HomeState, now: Date): Set<string> {
  return hiddenAmong(state, feedingIds(state, journeeSources(state, now).sources));
}

function hiddenAmong(state: HomeState, feeding: Set<string>): Set<string> {
  return new Set(state.widgets.filter((w) => feeding.has(w.id) && !("error" in w) && w.state.onHome !== true).map((w) => w.id));
}

/**
 * Every widget's resolved summary, on its data or else its example; `order` is set by the caller. The tile is never a
 * source; an unreadable or invalid summary drops its widget only, its errors kept apart.
 */
function journeeSources(state: HomeState, now: Date, locale?: string): { sources: JourneeSource[]; resumeErrors: Map<string, string>; declared: number } {
  const sources: JourneeSource[] = [];
  const resumeErrors = new Map<string, string>();
  // Widgets with a resume.json, valid or not: the tile is « empty » only without any.
  let declared = 0;
  for (const w of state.widgets) {
    if ("error" in w || w.declaration.builtin === "journee" || !w.resume) continue;
    declared++;
    const data = w.data ?? w.example;
    if (!("errors" in w.resume) && data === null) continue;
    let items: ReturnType<typeof resolveResume>;
    try {
      items = "errors" in w.resume ? w.resume : resolveResume(w.resume, data, { now, locale });
    } catch (e) {
      // A resolver bug drops this widget only; logged by name, its message may quote the data.
      console.error(`[ressac] resume of widget ${w.id} unresolved:`, (e as Error).name);
      items = { errors: ["resume.json : résumé illisible"] };
    }
    if ("errors" in items) resumeErrors.set(w.id, items.errors.join(" ; "));
    else sources.push({ id: w.id, name: w.declaration.name, order: -1, items });
  }
  return { sources, resumeErrors, declared };
}

/** The tile's model for its stored period (back to today on another day) and pin; the JSON-RPC turns its dates into strings. */
function tileModel(sources: JourneeSource[], declared: number, tile: WidgetState, now: Date): Wire<Journee> {
  const period = tile.period && tile.periodDay === localDay(now) ? tile.period : "today";
  return composeJournee(sources, { now, period, declared, ...(tile.pinned ? { pinned: tile.pinned } : {}) }) as unknown as Wire<Journee>;
}

/** « Ajouter Votre journée »: the builtin's only file, through the confined write. False when its folder already exists. */
export async function addJournee(c: SpacePaths): Promise<boolean> {
  if (await lstat(join(c.widgets, JOURNEE_ID)).then(() => true, () => false)) return false;
  const names = [...relative(c.root, c.widgets).split(sep), JOURNEE_ID];
  const r = await inFolder(c.root, names, writeEntries, [[["widget.json", Buffer.from(JSON.stringify(JOURNEE_DECLARATION, null, 2)).toString("base64")]], []], { create: true });
  if (r !== "done") throw new Error("widget.json de Votre journée non écrit");
  return true;
}

/** Ressac's own widgets shipped as templates: added from the home's menu or Réglages, never written by the agent. */
const BUILTIN_TEMPLATES = ["agenda", "mails", "meteo-ressac", "flux"] as const;
export type BuiltinTemplate = (typeof BUILTIN_TEMPLATES)[number];

/**
 * « Ajouter … » for Agenda, Mails, Météo or Flux: the shipped template's files in the space's language, through the
 * confined write, then shown on the home. False when its folder already exists.
 */
export async function addBuiltinWidget(c: SpacePaths, widgetsFolder: string, id: unknown, locale: string, models = DEFAULT_TEMPLATES): Promise<boolean> {
  if (!BUILTIN_TEMPLATES.includes(id as BuiltinTemplate)) throw new Error(`widget inconnu : ${String(id)}`);
  const added = await copyBuiltinWidget(c, id as BuiltinTemplate, locale, models);
  // The user asked to see it on the home, even if it was already there hidden.
  await setOnHome(c, widgetsFolder, id, true);
  return added;
}

/** The shipped template of `id` in its folder, left hidden by the default rule. False when its folder already exists. */
export async function copyBuiltinWidget(c: SpacePaths, id: BuiltinTemplate, locale: string, models = DEFAULT_TEMPLATES): Promise<boolean> {
  if (await lstat(join(c.widgets, id)).then(() => true, () => false)) return false;
  const lang = (await languagesOf(models)).includes(locale) ? locale : "en";
  const source = join(models, lang, "widgets", id);
  const files = await Promise.all((await readdir(source)).map(async (n) => [n, (await readFile(join(source, n))).toString("base64")] as [string, string]));
  const names = [...relative(c.root, c.widgets).split(sep), id];
  const r = await inFolder(c.root, names, writeEntries, [files, []], { create: true });
  if (r !== "done") throw new Error(`${id} non écrit`);
  return true;
}

const browserHomes = new Map<string, Promise<void>>();

/**
 * The home in Navigateur mode (AI off): the tile, and Météo unless the user removed it. A space without widgets gets
 * the marker first, so the first `initSpace` still places the AI starters. One run per space at a time.
 */
export function ensureBrowserHome(c: SpacePaths, o: { locale: string; meteoRemoved: boolean }, models = DEFAULT_TEMPLATES): Promise<void> {
  const running = browserHomes.get(c.root);
  if (running) return running;
  const run = (async () => {
    // AI never on: no space yet. Only its root is made here, every folder below through the confined write.
    await mkdir(c.root, { recursive: true });
    if (!(await lstat(c.widgets).then(() => true, () => false))) {
      const r = await inFolder(c.root, relative(c.root, c.home).split(sep), writeEntries, [[[BROWSER_HOME_MARKER, ""]], []], { create: true });
      if (r !== "done") throw new Error("repère de l'accueil non écrit");
    }
    await addJournee(c);
    if (!o.meteoRemoved) await copyBuiltinWidget(c, "meteo-ressac", o.locale, models);
  })().finally(() => browserHomes.delete(c.root));
  browserHomes.set(c.root, run);
  return run;
}

/** Navigateur mode shows Ressac's own widgets only; `aiNeeded`: the others, left out because they need AI. */
export function browserHomeView(state: HomeState): { state: HomeState; aiNeeded: number } {
  const ours = (w: HomeState["widgets"][number]) => ("error" in w ? BUILTIN_IDS.includes(w.id) : w.declaration.builtin !== undefined);
  const widgets = state.widgets.filter(ours);
  return { state: { widgets }, aiNeeded: state.widgets.length - widgets.length };
}

/**
 * AI on, a home that has the agent's own `meteo`: Météo is left out (no duplicate) until the user adds it from the
 * home's menu (« Ajouter la météo » sets `onHome`). Any choice is the user's: hidden later (`onHome: false`), it stays
 * under the tile. Navigateur mode shows it: the agent's widget is not shown there.
 */
export function agentMeteoView(state: HomeState): HomeState {
  const ours = state.widgets.find((w) => w.id === "meteo-ressac");
  if (!ours || "error" in ours || ours.state.onHome !== undefined || !state.widgets.some((w) => w.id === "meteo")) return state;
  return { widgets: state.widgets.filter((w) => w !== ours) };
}
/** The same rule for the collector: nothing is read for a Météo the home leaves out. */
export async function meteoLeftOut(c: SpacePaths, widgetsFolder: string): Promise<boolean> {
  const agent = await lstat(join(c.widgets, "meteo")).then(() => true, () => false);
  return agent && (await readWidgetState(widgetsFolder, "meteo-ressac")).onHome === undefined;
}

const JOURNEE_DECLARATION = {
  name: "Votre journée",
  builtin: "journee",
  sizes: { min: { w: 4, h: 4 }, max: { w: 12, h: 10 }, default: { w: 8, h: 9 } },
  sources: { account: [], public: [], web: false },
};
const PERIODS: readonly JourneePeriod[] = ["today", "tomorrow", "week"];

/** A builtin tile of this home, else throws. */
async function builtinTile(c: SpacePaths, widgetsFolder: string, id: unknown): Promise<string> {
  const w = typeof id === "string" ? await readOneWidget(c, widgetsFolder, id) : undefined;
  if (!w || "error" in w || w.declaration.builtin !== "journee") throw new Error(`pas une tuile Votre journée : ${String(id)}`);
  return w.id;
}

/** The tile's period, with the day it was chosen: the tile reopens on today another day. */
export async function setJourneePeriod(c: SpacePaths, widgetsFolder: string, id: unknown, period: unknown, now: Date): Promise<void> {
  if (!PERIODS.includes(period as JourneePeriod)) throw new Error(`période invalide : ${String(period)}`);
  const tile = await builtinTile(c, widgetsFolder, id);
  await changeWidgetState(widgetsFolder, tile, (s) => ({ ...s, period: period as JourneePeriod, periodDay: localDay(now) }));
}

/** « Toujours en titre »: the pinned source's id, or null to unpin. */
export async function pinJournee(c: SpacePaths, widgetsFolder: string, id: unknown, source: unknown): Promise<void> {
  if (source !== null && !(typeof source === "string" && ID_WIDGET.test(source))) throw new Error(`widget invalide : ${String(source)}`);
  const tile = await builtinTile(c, widgetsFolder, id);
  await changeWidgetState(widgetsFolder, tile, ({ pinned: _, ...s }) => (source === null ? s : { ...s, pinned: source }));
}

/** « Montrer les données à l'agent », from the widget's menu: the browser's own setting, outside the agent's workspace. */
export async function setShowData(c: SpacePaths, widgetsFolder: string, id: unknown, on: unknown): Promise<void> {
  if (typeof on !== "boolean") throw new Error("showData : booléen attendu");
  const w = typeof id === "string" ? await readOneWidget(c, widgetsFolder, id) : undefined;
  if (!w) throw new Error(`widget inconnu : ${String(id)}`);
  // Tied to the sources declared now: the agent adding one (an account…) unticks it.
  await changeWidgetState(widgetsFolder, w.id, (s) => ({ ...s, showData: on, ...(on && !("error" in w) ? { showDataFor: sourcesKey(w.declaration.sources) } : {}) }));
}

/** « Afficher sur l'accueil » / « Masquer de l'accueil »: the browser's own setting, outside the agent's workspace. */
export async function setOnHome(c: SpacePaths, widgetsFolder: string, id: unknown, on: unknown): Promise<void> {
  if (typeof on !== "boolean") throw new Error("onHome : booléen attendu");
  const w = typeof id === "string" ? await readOneWidget(c, widgetsFolder, id) : undefined;
  if (!w) throw new Error(`widget inconnu : ${String(id)}`);
  const state = () => changeWidgetState(widgetsFolder, w.id, (s) => ({ ...s, onHome: on }));
  // Its old place goes: shown again, it lands at its default size in the first free spot.
  const layout = () => queued(c.layout, async () => writeLayout(c, (await readFreeLayout(c, true)).filter((p) => p.id !== w.id)));
  // The write that takes it off the grid goes first: a watch re-read between the two never shows it moving.
  if (on) await layout().then(state);
  else await state().then(layout);
}

/**
 * A layout sent by the UI: integers, within the home, a known widget, only once, without
 * overlap. Refused as a whole otherwise (the UI then re-reads the old layout): `lireDispositionLibre`
 * returns [] for an overlapping layout, and writing it would erase the whole placement at the next read.
 */
export function validatePlacements(raw: unknown, ids: readonly string[]): FreePlacement[] {
  if (!Array.isArray(raw)) throw new Error("placements invalides : liste attendue");
  const known = new Set(ids);
  const placements = raw.map((p) => {
    const r = FreePlacement.safeParse(p);
    if (!r.success) throw new Error(`placements invalides : ${r.error.message}`);
    if (!known.has(r.data.id)) throw new Error(`widget inconnu : ${r.data.id}`);
    return r.data;
  });
  const seen = new Set<string>();
  for (const p of placements) {
    if (seen.has(p.id)) throw new Error(`widget placé deux fois : ${p.id}`);
    seen.add(p.id);
  }
  for (let i = 0; i < placements.length; i++) {
    const a = placements[i]!;
    for (let j = i + 1; j < placements.length; j++) {
      const b = placements[j]!;
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)
        throw new Error(`widgets qui se chevauchent : ${a.id} et ${b.id}`);
    }
  }
  return placements;
}

/** The new layout, already validated: atomic write, in series (two close drags are not lost). */
export function placeWidgets(c: SpacePaths, placements: readonly FreePlacement[], shown?: ReadonlySet<string>): Promise<void> {
  return queued(c.layout, async () => {
    // AI off (`shown`: the widgets it shows): the ones left out keep their places for when AI is back, unless a new
    // place covers one (an overlapping layout reads as none at all): that one lands in the first gap then.
    const covers = (a: FreePlacement, b: FreePlacement) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const kept = shown ? (await readFreeLayout(c, true).catch(() => [])).filter((k) => !shown.has(k.id) && !placements.some((p) => covers(p, k))) : [];
    await writeLayout(c, [...placements, ...kept]);
  });
}

const writeLayout = (c: SpacePaths, widgets: readonly FreePlacement[]) =>
  writeAtomic(c.layout, JSON.stringify({ version: 3, widgets }, null, 2));

/**
 * The user removes a widget: its folder goes to home/.trash (nothing is destroyed), its place is freed and
 * `forget` removes its grant and its data (a widget recreated under the same id must not inherit the grant).
 */
export async function removeWidget(c: SpacePaths, id: string, forget: (id: string) => Promise<void>): Promise<void> {
  if (!ID_WIDGET.test(id)) throw new Error(`id de widget invalide : ${id}`);
  await queued(c.layout, async () => {
    const remaining = (await readFreeLayout(c, true)).filter((p) => p.id !== id);
    const trash = join(c.home, ".trash");
    await mkdir(trash, { recursive: true });
    await rename(join(c.widgets, id), join(trash, `${id}-${Date.now()}`));
    await writeLayout(c, remaining);
  });
  await forget(id);
}

/** The kept executions of a widget (`<dossierWidgets>/<id>`), outside the space; nothing for an invalid id. */
export async function executionsWidget(widgetsFolder: string, id: string): Promise<ResumeExecution[]> {
  if (!ID_WIDGET.test(id)) return [];
  return listRuns(join(widgetsFolder, id));
}

/** An execution of a widget; null if one of the two ids is invalid (never a path) or if it no longer exists. */
export async function executionWidget(widgetsFolder: string, id: string, execution: string): Promise<Execution | null> {
  if (!ID_WIDGET.test(id) || !ID_EXECUTION.test(execution)) return null;
  return readRun(join(widgetsFolder, id), execution);
}
