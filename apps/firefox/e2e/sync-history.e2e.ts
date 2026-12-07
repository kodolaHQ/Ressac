import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Action } from "../shared/api";
import { DEFAULT_AURA } from "../shared/aura";
import { DEFAULT_PROFILE } from "../shared/model";
import type { SyncRecord } from "../shared/sync";
import { between } from "../core/sync/order";
import { visitRecordId } from "../core/sync/history";
import { createSync, type Sync } from "../host/sync/engine";
import { newStore } from "../test/sync/harness";
import { dispatch, state, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, inUi, missingApi, pressKeys, waitUi } from "./ui";

// Browsing history across devices: « Mac » is an engine in this test process that made the vault (as in
// sync-spaces.e2e.ts) and wrote two visits; the app joins it with the recovery words. Its visits go out every 500 ms.

let w: LaunchedRessac | undefined;
let m: Marionette;
let other: Sync | undefined;
const temps: string[] = [];
afterEach(async () => {
  try {
    if (w) expect(await missingApi(m)).toEqual([]);
  } finally {
    other?.stop();
    other = undefined;
    await w?.close();
    w = undefined;
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  }
});

const tid = (id: string) => `[data-testid="${id}"]`;
const has = (sel: string, ms = 10_000) => waitUi(m, "return !!doc.querySelector(arguments[0])", [sel], ms);
const shows = (sel: string, wanted: string, ms = 10_000) =>
  waitUi(m, "return doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ').includes(arguments[1])", [sel, wanted], ms);
const fill = (sel: string, value: string) =>
  inUi(m, "const el = doc.querySelector(arguments[0]); el.focus(); el.value = arguments[1]; el.dispatchEvent(new ui.Event('input', { bubbles: true }));", [sel, value]);

const SPACE = "s-travail";
const RECENT = { url: "https://example.org/recent", title: "Synchro Mac récent", ago: 5 * 60_000 };
// Outside « Dernière heure »: what stays after a clear, and the row the checks wait on before reading what left.
const OLD = { url: "https://example.org/ancien", title: "Synchro Mac ancien", ago: 2 * 3600_000 };
const HERE = "Synchro ici";
/** The rows of the last hour gone, the older one kept. */
const cleared = (titles: string[], gone = [HERE, RECENT.title]) => titles.includes(OLD.title) && !gone.some((t) => titles.includes(t));

let got: SyncRecord[] = [];

/** « Mac » makes a vault with « Travail » and its two visits in it, and polls it; its recovery words. */
async function macVault() {
  const root = mkdtempSync(join(tmpdir(), "ressac-sync-history-"));
  temps.push(root);
  const folder = join(root, "cloud");
  mkdirSync(folder);
  got = [];
  other = createSync({ dataDir: join(root, "mac"), appVersion: "1.0.0", key: newStore(), apply: (r) => got.push(...r), pollMs: 500, device: { name: "Mac", platform: "darwin" } });
  await other.enable(folder);
  const records = await other.records(["visit"]);
  if (!records || records === "unready") throw new Error("the new vault is not readable");
  const visit = (v: typeof RECENT) => ({
    kind: "visit",
    id: visitRecordId(records.self, SPACE, v.url),
    data: { url: v.url, spaceId: SPACE, title: v.title, lastVisit: new Date(Date.now() - v.ago).toISOString(), visits: 1 },
  });
  await other.put([
    { kind: "space", id: SPACE, data: { name: "Travail", icon: "💼", aura: DEFAULT_AURA, profile: DEFAULT_PROFILE, order: between(null, null) } },
    visit(RECENT),
    visit(OLD),
  ]);
  await other.scan();
  const words = await other.createRecovery();
  await other.start();
  return { root, folder, words };
}

async function launch(root: string, folder: string) {
  w = await launchRessac({ env: { RESSAC_TEST_REAUTH: "pass", RESSAC_TEST_SYNC_PICK: folder, RESSAC_TEST_KEYCHAIN: join(root, "keychain"), RESSAC_TEST_VISITS_EVERY_MS: "500" } });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitUi(m, "return !!doc.querySelector('[data-testid=\"sidebar\"]')");
}

/** Réglages › Synchronisation › the folder › « Clé de secours » (as in sync-spaces.e2e.ts); in once « Travail » is here. */
async function joinWithWords(words: string[]) {
  await click(m, tid("settings-button"));
  await has(tid("settings-page"));
  await click(m, tid("settings-nav-sync"));
  await click(m, tid("sync-join-pick"));
  await click(m, tid("sync-recover-open"));
  await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 24", [tid("sync-recover-word")]);
  await fill(tid("sync-recover-word"), words.join(" "));
  await click(m, tid("sync-recover"));
  await shows(`${tid("sync-device")}[data-self="true"]`, "Clé de secours, non confirmé", 30_000);
  await shows(tid("space-title"), "Travail", 60_000);
}

const windowId = async () => (await state(m)).windows[0]!.id;
const recentTitles = () => inUi<string[]>(m, "return (await ui.ressac.history.recent()).map((v) => v.title)");
/** « Mac » has received a record of this kind that `ok` accepts. */
const macGot = (kind: string, ok: (r: SyncRecord) => boolean) => expect.poll(() => got.some((r) => r.kind === kind && ok(r)), { timeout: 60_000 }).toBe(true);
const dataOf = (r: SyncRecord) => (r.del ? {} : (r.data as Record<string, unknown>));

/** A page titled « Synchro ici » visited by the user (an agent visit never syncs) in « Travail », then its tab closed (an open tab hides its history row in ⌘T); once « Mac » has it. */
async function visitHere(): Promise<SyncRecord> {
  const server = await startServer({ routes: { "/ici": (_q, res) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<title>${HERE}</title><p>Ici</p>`) } });
  try {
    const url = `${server.url}/ici`;
    const before = new Set(Object.keys((await state(m)).tabs));
    const after = await dispatch(m, { type: "openTab", windowId: await windowId(), url, agentReached: false });
    await expect.poll(recentTitles, { timeout: 30_000 }).toContain(HERE);
    await dispatch(m, { type: "closeTab", id: Object.keys(after.tabs).find((id) => !before.has(id))! } as Action);
    await macGot("visit", (r) => dataOf(r).url === url && dataOf(r).spaceId === SPACE && dataOf(r).title === HERE);
    return got.find((r) => r.kind === "visit" && dataOf(r).url === url)!;
  } finally {
    await server.close();
  }
}

/** The titles of ⌘T's history rows for `text`, read once the row titled `anchor` is there. */
async function commandHistory(text: string, anchor: string): Promise<string[]> {
  await pressKeys(m, "Meta+t");
  await waitUi(m, "return doc.activeElement?.dataset.testid === 'command-input'");
  await inUi(m, "const f = doc.activeElement; f.value = arguments[0]; f.dispatchEvent(new ui.Event('input', { bubbles: true }));", [text]);
  const rows = `${tid("command-row")}[data-type="history"]`;
  await waitUi(m, "return [...doc.querySelectorAll(arguments[0])].some((e) => e.textContent.includes(arguments[1]))", [rows, anchor], 60_000);
  const titles = await inUi<string[]>(m, "return [...doc.querySelectorAll(arguments[0])].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())", [rows]);
  await pressKeys(m, "Escape");
  await waitUi(m, "return !doc.querySelector(arguments[0])", [tid("command-bar")]);
  return titles;
}

const PANEL = tid("history");
const panelTitles = () => inUi<string[]>(m, "return [...doc.querySelectorAll(arguments[0] + ' a .title')].map((e) => e.textContent)", [PANEL]);

describe("sync: history", () => {
  it("the other device's visit is found in ⌘T, and a visit here reaches it", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    expect(await commandHistory("Synchro", RECENT.title)).toEqual(expect.arrayContaining([expect.stringContaining(RECENT.title), expect.stringContaining(OLD.title)]));
    await visitHere();
  });

  it("the other device's « Dernière heure » erases it here, from ⌘T and Historique", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    // Once « Mac » has this device's visit, its gate's refresh has run: a clear put now is not a pre-link one.
    const mine = await visitHere();
    await expect.poll(recentTitles, { timeout: 30_000 }).toEqual(expect.arrayContaining([HERE, RECENT.title, OLD.title]));
    const at = Date.now();
    await other!.put([{ kind: "history-clear", id: crypto.randomUUID(), data: { from: new Date(at - 3600_000).toISOString(), at: new Date(at).toISOString() } }]);

    // Only the cleared rows are checked: other rows (a new tab's page) may come and go.
    await expect.poll(async () => cleared(await recentTitles()), { timeout: 60_000 }).toBe(true);
    // This device's own row left the vault too.
    await macGot("visit", (r) => r.id === mine.id && !!r.del);
    const found = await commandHistory("Synchro", OLD.title);
    expect(found.filter((t) => t.includes(HERE) || t.includes(RECENT.title))).toEqual([]);
    await pressKeys(m, "Meta+y");
    await has(PANEL);
    await expect.poll(async () => cleared(await panelTitles()), { timeout: 10_000 }).toBe(true);
  });

  it("« Effacer l'historique › Dernière heure » here goes to the other device", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await expect.poll(recentTitles, { timeout: 60_000 }).toEqual(expect.arrayContaining([RECENT.title, OLD.title]));
    await pressKeys(m, "Meta+y");
    await has(PANEL);
    await click(m, `${PANEL} button`, { text: "Effacer l'historique" });
    await click(m, `${PANEL} button`, { text: "Dernière heure" });
    await expect.poll(async () => cleared(await panelTitles(), [RECENT.title]), { timeout: 30_000 }).toBe(true);
    await macGot("history-clear", (r) => {
      const d = dataOf(r);
      // « Dernière heure » is an hour before the press; `at` is the host's clock a moment later.
      const span = typeof d.from === "string" && typeof d.at === "string" ? Date.parse(d.at) - Date.parse(d.from) : NaN;
      return span >= 3600_000 && span < 3600_000 + 60_000;
    });
  });
});
