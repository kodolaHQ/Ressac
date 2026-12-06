import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Action } from "../shared/api";
import { DEFAULT_AURA } from "../shared/aura";
import { DEFAULT_PROFILE } from "../shared/model";
import type { SyncRecord } from "../shared/sync";
import { between } from "../core/sync/order";
import { createSync, type Sync } from "../host/sync/engine";
import { newStore } from "../test/sync/harness";
import { dispatch, state, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, inUi, missingApi, pressKeys, waitUi } from "./ui";

// Spaces, folders, pinned tabs and essentials across devices: « Mac » is an engine in this test process that made the
// vault; the app joins it from Réglages with the recovery words (folder through RESSAC_TEST_SYNC_PICK, keyring in a file).

let w: LaunchedRessac | undefined;
let m: Marionette;
let other: Sync | undefined;
/** The folders a test made (cloud folder, keychain, the other device's data): removed once both devices have stopped. */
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
const gone = (sel: string, ms = 10_000) => waitUi(m, "return !doc.querySelector(arguments[0])", [sel], ms);
const shows = (sel: string, wanted: string, ms = 10_000) =>
  waitUi(m, "return doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ').includes(arguments[1])", [sel, wanted], ms);
const fill = (sel: string, value: string) =>
  inUi(m, "const el = doc.querySelector(arguments[0]); el.focus(); el.value = arguments[1]; el.dispatchEvent(new ui.Event('input', { bubbles: true }));", [sel, value]);
const NO_WEB = { "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 1, "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 1 };

const SPACE = "s-travail", PINNED = "p-courrier", ESSENTIAL = "e-agenda";
const first = between(null, null);
/** The records « Mac » holds, in the shape core/sync/spaces.ts `toRecords` writes. */
const MAC_RECORDS = [
  { kind: "space", id: SPACE, data: { name: "Travail", icon: "💼", aura: DEFAULT_AURA, profile: DEFAULT_PROFILE, order: first } },
  { kind: "pinned", id: PINNED, data: { space: SPACE, url: "https://example.org/courrier", title: "Courrier", favicon: null, folder: null, order: first } },
  { kind: "essential", id: ESSENTIAL, data: { url: "https://example.org/agenda", title: "Agenda", favicon: null, site: null, order: first } },
];

/** What « Mac » received from the other devices. */
let got: SyncRecord[] = [];
/** « Mac » makes a vault with « Travail », its pinned tab and an essential (and `tabs` if given), and polls it; its recovery words. */
async function macVault(tabs?: { url: string; title: string; space: string }[]) {
  const root = mkdtempSync(join(tmpdir(), "ressac-sync-spaces-"));
  temps.push(root);
  const folder = join(root, "cloud");
  mkdirSync(folder);
  got = [];
  other = createSync({ dataDir: join(root, "mac"), appVersion: "1.0.0", key: newStore(), apply: (r) => got.push(...r), pollMs: 500, device: { name: "Mac", platform: "darwin" } });
  await other.enable(folder);
  const records = await other.records(["tabs"]);
  if (!records || records === "unready") throw new Error("the new vault is not readable");
  await other.put([...MAC_RECORDS, ...(tabs ? [{ kind: "tabs", id: records.self, data: { tabs } }] : [])]);
  await other.scan();
  const words = await other.createRecovery();
  await other.start();
  return { root, folder, words };
}

async function launch(root: string, folder: string, prefs?: Record<string, string | number | boolean>) {
  w = await launchRessac({ env: { RESSAC_TEST_REAUTH: "pass", RESSAC_TEST_SYNC_PICK: folder, RESSAC_TEST_KEYCHAIN: join(root, "keychain") }, prefs });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitUi(m, "return !!doc.querySelector('[data-testid=\"sidebar\"]')");
}

/** Réglages › Synchronisation › the folder › « Clé de secours »: in once this device is listed as an unconfirmed recovery. */
async function joinWithWords(words: string[]) {
  await click(m, tid("settings-button"));
  await has(tid("settings-page"));
  await click(m, tid("settings-nav-sync"));
  await click(m, tid("sync-join-pick"));
  await click(m, tid("sync-recover-open"));
  await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 24", [tid("sync-recover-word")]);
  // The whole list pasted into the first field fills all 24.
  await fill(tid("sync-recover-word"), words.join(" "));
  await click(m, tid("sync-recover"));
  await shows(`${tid("sync-device")}[data-self="true"]`, "Clé de secours, non confirmé", 30_000);
}

const windowId = async () => (await state(m)).windows[0]!.id;
const publicNames = async () => (await state(m)).spaces.filter((s) => !s.private).map((s) => s.name);
/** « Mac » has received a live record of this kind that `ok` accepts. */
const macGot = (kind: string, ok: (data: Record<string, unknown>) => boolean) =>
  expect.poll(() => got.some((r) => r.kind === kind && !r.del && !!r.data && ok(r.data as Record<string, unknown>)), { timeout: 60_000 }).toBe(true);

describe("sync: spaces and the other devices' tabs", () => {
  it("an untouched device takes the other's spaces", { timeout: 180_000 }, async () => {
    const server = await startServer();
    try {
      const { root, folder, words } = await macVault();
      await launch(root, folder);
      await joinWithWords(words);
      // No question asked: « Travail » with its pinned tab and the essential, in place of the fresh space.
      await shows(tid("space-title"), "Travail", 60_000);
      await has(`${tid("pinned")} ${tid(`favorite-${PINNED}`)}`);
      await has(`${tid("essentials")} ${tid(`favorite-${ESSENTIAL}`)}`);
      expect(await inUi(m, "return !!doc.querySelector(arguments[0])", [tid("sync-spaces-dialog")])).toBe(false);
      expect(await publicNames()).toEqual(["Travail"]);

      // A tab pinned here goes to « Mac ».
      const url = `${server.url}/a.html`;
      const before = new Set(Object.keys((await state(m)).tabs));
      const after = await dispatch(m, { type: "openTab", windowId: await windowId(), url });
      const tab = Object.keys(after.tabs).find((id) => !before.has(id))!;
      await dispatch(m, { type: "pinTab", id: tab });
      await macGot("pinned", (d) => d.url === url && d.space === SPACE);
    } finally {
      server.close();
    }
  });

  it("a device with its own space is asked; Fusionner keeps both", { timeout: 180_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await dispatch(m, { type: "createSpace", name: "Perso", icon: "🏡", private: false, profile: DEFAULT_PROFILE, windowId: await windowId() } as Action);
    const perso = (await state(m)).spaces.findLast((s) => s.name === "Perso")!.id;
    await joinWithWords(words);
    await has(tid("sync-spaces-dialog"), 60_000);
    await click(m, tid("sync-spaces-merge"));
    await gone(tid("sync-spaces-dialog"), 30_000);
    await has(tid(`space-${SPACE}`));
    await has(tid(`space-${perso}`));
    await expect.poll(publicNames).toEqual(expect.arrayContaining(["Travail", "Perso"]));
    // This device's space goes to « Mac » under its own id.
    await expect.poll(() => got.some((r) => r.kind === "space" && r.id === perso && !r.del && (r.data as { name?: unknown } | undefined)?.name === "Perso"), { timeout: 60_000 }).toBe(true);
  });

  it("Remplacer, confirmed, leaves only the other's spaces and keeps the open tabs", { timeout: 180_000 }, async () => {
    const server = await startServer();
    try {
      const { root, folder, words } = await macVault();
      await launch(root, folder);
      await dispatch(m, { type: "createSpace", name: "Perso", icon: "🏡", private: false, profile: DEFAULT_PROFILE, windowId: await windowId() } as Action);
      const url = `${server.url}/a.html`;
      const before = new Set(Object.keys((await state(m)).tabs));
      const after = await dispatch(m, { type: "openTab", windowId: await windowId(), url });
      const tab = Object.keys(after.tabs).find((id) => !before.has(id))!;
      const mine = await publicNames();
      await joinWithWords(words);
      await has(tid("sync-spaces-dialog"), 60_000);

      // Escape never picks on the first step: the dialog stays, nothing changed. A pick would disable the buttons
      // (busy) and close the dialog, so the press on « Remplacer » just below would fail.
      await pressKeys(m, "Escape");
      expect(await inUi(m, "return !!doc.querySelector(arguments[0])", [tid("sync-spaces-replace-warning")])).toBe(false);
      await click(m, tid("sync-spaces-replace"));
      await has(tid("sync-spaces-replace-warning"));
      expect(await publicNames()).toEqual(mine);
      // On the confirmation, Escape goes back (and shows the keys reach the dialog).
      await pressKeys(m, "Escape");
      await gone(tid("sync-spaces-replace-warning"));
      await has(tid("sync-spaces-replace"));

      await click(m, tid("sync-spaces-replace"));
      await has(tid("sync-spaces-replace-warning"));
      await click(m, tid("sync-spaces-replace-confirm"));
      await gone(tid("sync-spaces-dialog"), 30_000);
      await expect.poll(publicNames, { timeout: 30_000 }).toEqual(["Travail"]);
      await has(tid(`space-${SPACE}`));
      expect((await state(m)).tabs[tab]?.url).toBe(url);
    } finally {
      server.close();
    }
  });

  it("the other device's open tab is found in the command bar", { timeout: 180_000 }, async () => {
    const { root, folder, words } = await macVault([{ url: "https://example.org/distant", title: "Exemple distant", space: "Travail" }]);
    // The line opens a real address: no request leaves the machine.
    await launch(root, folder, NO_WEB);
    await joinWithWords(words);
    // Read at each opening of the bar: wait until the vault was read here.
    await waitUi(m, "return (await ui.ressac.settings.sync.otherTabs()).length > 0", [], 60_000);
    await pressKeys(m, "Meta+t");
    await waitUi(m, "return doc.activeElement?.dataset.testid === 'command-input'");
    await inUi(m, "const f = doc.activeElement; f.value = arguments[0]; f.dispatchEvent(new ui.Event('input', { bubbles: true }));", ["distant"]);
    await waitUi(m, "return [...doc.querySelectorAll(arguments[0])].some((e) => e.textContent.trim() === arguments[1])", [tid("command-section"), "Sur Mac"]);
    const row = `${tid("command-row")}[data-type="remote"]`;
    await shows(row, "Exemple distant");
    await click(m, `${row} button`);
    await expect.poll(async () => Object.values((await state(m)).tabs).some((t) => t.url === "https://example.org/distant"), { timeout: 30_000 }).toBe(true);
  });
});
