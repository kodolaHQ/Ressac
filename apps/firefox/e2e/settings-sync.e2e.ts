import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSync, type Sync } from "../host/sync/engine";
import { newStore } from "../test/sync/harness";
import { dispatch, state, waitFor, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, inUi, missingApi, waitUi } from "./ui";

// Réglages › Synchronisation on one device: the folder through RESSAC_TEST_SYNC_PICK (no native picker), reauth through
// RESSAC_TEST_REAUTH, the vault keyring in a file through RESSAC_TEST_KEYCHAIN (never the owner's key store).

let w: LaunchedRessac | undefined;
let m: Marionette;
/** The folders a test made (cloud folder, keychain, other devices' data): removed once Ressac has closed. */
const temps: string[] = [];
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};
afterEach(async () => {
  try {
    if (w) expect(await missingApi(m)).toEqual([]);
  } finally {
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
const texts = (sel: string) => inUi<string[]>(m, "return [...doc.querySelectorAll(arguments[0])].map((e) => e.textContent.trim())", [sel]);
/** Sets a field as typing would (an input event); `index` picks among several matches. */
const fill = (sel: string, value: string, index = 0) =>
  inUi(m, "const el = doc.querySelectorAll(arguments[0])[arguments[2]]; el.focus(); el.value = arguments[1]; el.dispatchEvent(new ui.Event('input', { bubbles: true }));", [sel, value, index]);

async function openSync(reauth = "pass") {
  const temp = tempDir("ressac-sync-e2e-");
  const folder = join(temp, "cloud");
  mkdirSync(folder);
  w = await launchRessac({
    env: { RESSAC_TEST_REAUTH: reauth, RESSAC_TEST_SYNC_PICK: folder, RESSAC_TEST_KEYCHAIN: join(temp, "keychain") },
  });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await click(m, tid("settings-button"));
  await has(tid("settings-page"));
  await click(m, tid("settings-nav-sync"));
  await has(tid("sync-setup-pick"));
  return folder;
}
/** Calls the host's sync RPC from the chrome, past the pane and its reauth: sync turned off « elsewhere ». */
const hostSync = (method: string) =>
  m.execute(`return (async () => { const store = await ChromeUtils.importESModule("chrome://browser/content/ressac/store.sys.mjs").ready; await store.agent.request(arguments[0], {}); return 1; })();`, [method]);
const selfRow = `${tid("sync-device")}[data-self="true"]`;

describe("Réglages › Synchronisation", () => {
  it("turns sync on in an empty folder, checks three recovery words back, lists this device, and turns off", { timeout: 180_000 }, async () => {
    await openSync();
    await click(m, tid("sync-setup-pick"));
    // An empty folder: on at once, then the recovery key offered.
    await has(tid("sync-recovery-offer"), 30_000);
    await click(m, tid("sync-recovery-create"));
    await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 24", [tid("sync-word")], 30_000);
    const words = await texts(tid("sync-word"));
    expect(words.every((x) => /^[a-z]+$/.test(x))).toBe(true);
    await shows(tid("sync-recovery-words"), "Ces mots ouvrent tout");

    await click(m, tid("sync-recovery-noted"));
    await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 3", [tid("sync-recovery-answer")]);
    // The words step fades out (150 ms) while the check step comes in: wait for it to leave.
    await gone(tid("sync-word"));
    const asked = (await inUi<string[]>(m, "return [...doc.querySelectorAll(arguments[0])].map((e) => e.dataset.position)", [tid("sync-recovery-answer")])).map(Number);
    // One wrong word: refused, the screen stays.
    const wrong = words.find((x) => x !== words[asked[0]! - 1])!;
    await fill(tid("sync-recovery-answer"), wrong, 0);
    await fill(tid("sync-recovery-answer"), words[asked[1]! - 1]!, 1);
    await fill(tid("sync-recovery-answer"), words[asked[2]! - 1]!, 2);
    await click(m, tid("sync-recovery-verify"));
    await has(tid("sync-recovery-wrong"));
    await has(tid("sync-recovery-words"));
    // The right ones: the words leave the page.
    await fill(tid("sync-recovery-answer"), words[asked[0]! - 1]!, 0);
    await click(m, tid("sync-recovery-verify"));
    await gone(tid("sync-recovery-words"));
    await shows(tid("sync-notice"), "Clé de secours en place");

    await shows(selfRow, "Cet appareil", 15_000);
    await shows(tid("sync-recovery-make"), "Générer une nouvelle clé de secours");

    await click(m, tid("sync-disable"));
    await has(tid("sync-setup-pick"));
    await gone(tid("sync-device"));
  });

  it("« Plus tard »: on without a recovery key, synced just now, and no space name in the folder in clear", { timeout: 180_000 }, async () => {
    const folder = await openSync();
    await click(m, tid("sync-setup-pick"));
    await has(tid("sync-recovery-offer"), 30_000);
    await click(m, tid("sync-recovery-later"));
    await shows(tid("settings-sync"), "Aucune clé de secours");
    await shows(selfRow, "à l'instant", 30_000);
    const name = "Zorglub-secret";
    const files = () => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
    const size = () => files().reduce((n, f) => n + statSync(f).size, 0);
    const before = size();
    await dispatch(m, { type: "createSpace", name, icon: "💼", private: false, profile: "default", windowId: (await state(m)).windows[0]!.id });
    // Written to the folder: then read whole, the name is nowhere.
    await expect.poll(size, { timeout: 60_000 }).toBeGreaterThan(before);
    for (const f of files()) expect(readFileSync(f, "latin1").includes(name), f).toBe(false);
  });

  it("a folder holding a vault: the recovery words refuse a wrong word and join with the right ones; another device's code shows", { timeout: 180_000 }, async () => {
    await openSync();
    await click(m, tid("sync-setup-pick"));
    await has(tid("sync-recovery-offer"), 30_000);
    await click(m, tid("sync-recovery-create"));
    await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 24", [tid("sync-word")], 30_000);
    const words = await texts(tid("sync-word"));
    // Turned off outside the pane while the words are on screen: they leave it (they must not come back at the next
    // enable). The vault stays in the folder, with the words in place.
    await hostSync("sync.disable");
    await has(tid("sync-setup-pick"), 15_000);
    await gone(tid("sync-recovery-words"));

    // « Configurer » on a folder holding a vault says so and joins only from the offered button.
    await click(m, tid("sync-setup-pick"));
    await shows(tid("sync-setup-has-vault"), "Ce dossier contient déjà une synchronisation", 30_000);
    await click(m, tid("sync-setup-join-instead"));
    await click(m, tid("sync-recover-open"));
    await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 24", [tid("sync-recover-word")]);
    // The whole list pasted into the first field fills all 24.
    await fill(tid("sync-recover-word"), words.join(" "), 0);
    await waitUi(m, "return [...doc.querySelectorAll(arguments[0])].map((e) => e.value).join(' ') === arguments[1]", [tid("sync-recover-word"), words.join(" ")]);
    // A word that is no recovery word: refused, nothing joined.
    await fill(tid("sync-recover-word"), "ressac", 0);
    await click(m, tid("sync-recover"));
    await shows(tid("sync-bad-words"), "Ces mots ne correspondent pas", 30_000);
    await fill(tid("sync-recover-word"), words[0]!, 0);
    await click(m, tid("sync-recover"));
    // In with the words: this device is listed as an unconfirmed recovery beside the one that made the vault.
    await shows(selfRow, "Clé de secours, non confirmé", 30_000);
    await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 2", [tid("sync-device")]);

    await click(m, tid("sync-disable"));
    await has(tid("sync-join-pick"));
    await click(m, tid("sync-join-pick"));
    await click(m, tid("sync-join"));
    await waitUi(m, "return /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(doc.querySelector(arguments[0])?.textContent ?? '')", [tid("sync-code")], 30_000);
    await shows(tid("settings-sync"), "saisissez ce code");
    // Waiting is said, with why it can take a while: the approval comes through the synced folder.
    await shows(tid("sync-joining-waiting"), "En attente de l'accord de l'autre appareil");
    // « Annuler » leaves the request: back to the start.
    await shows(tid("sync-disable"), "Annuler");
    await click(m, tid("sync-disable"));
    await has(tid("sync-join-pick"));
  });

  it("joining an empty folder says there is no sync there and writes nothing in it", { timeout: 120_000 }, async () => {
    const folder = await openSync();
    await click(m, tid("sync-join-pick"));
    await shows(tid("sync-no-vault"), "Aucune synchronisation ici", 30_000);
    expect(readdirSync(folder)).toEqual([]);
  });

  describe("a device asking to join", () => {
    let joiner: Sync | undefined;
    afterEach(() => {
      joiner?.stop();
      joiner = undefined;
    });
    // The pane, open behind, lists the same request with the same test ids: aim inside the dialog.
    const inDialog = (id: string) => `${tid("sync-request-dialog")} ${tid(id)}`;
    /** Sync on here, then another device (this test process) asks to join: its pairing code. */
    async function ask(reauth?: string): Promise<{ code: string; folder: string }> {
      const folder = await openSync(reauth);
      await click(m, tid("sync-setup-pick"));
      await has(tid("sync-recovery-offer"), 30_000);
      joiner = createSync({ dataDir: tempDir("ressac-joiner-"), appVersion: "1.0.0", key: newStore(), apply: () => {}, pollMs: 500, device: { name: "PC de bureau", platform: "linux" } });
      const st = await joiner.join(folder);
      if (st.kind !== "joining") throw new Error(st.kind);
      return { code: st.code, folder };
    }

    it("opens a dialog in the window; a malformed code is said, the right one pairs and the dialog goes", { timeout: 180_000 }, async () => {
      const { code } = await ask();
      await shows(tid("sync-request-dialog"), "« PC de bureau » veut rejoindre votre synchronisation", 30_000);
      await fill(inDialog("sync-request-code"), "1234");
      await click(m, inDialog("sync-request-approve"));
      await has(inDialog("sync-request-wrong"));
      await fill(inDialog("sync-request-code"), code);
      await click(m, inDialog("sync-request-approve"));
      await shows(inDialog("sync-request-ok"), "Inutile de retaper le code", 30_000);
      // Approved: no code field nor « Approuver » left to press again while the other device gets the approval.
      await gone(inDialog("sync-request-code"));
      await gone(inDialog("sync-request-approve"));
      await has(inDialog("sync-request-retype"));
      // The test's engine polls only once started (a joining one takes its key in its poll, as in test/sync/pairing.test.ts).
      await joiner!.start();
      await expect.poll(() => joiner!.status().kind, { timeout: 60_000 }).toMatch(/^(waiting|on)$/);
      // Joined: the request is gone from the host, the dialog with it.
      await gone(tid("sync-request-dialog"), 60_000);
    });

    it("Touch ID refused: the dialog says so, and can be tried again", { timeout: 180_000 }, async () => {
      const { code } = await ask("fail");
      await has(inDialog("sync-request-code"), 30_000);
      await fill(inDialog("sync-request-code"), code);
      await click(m, inDialog("sync-request-approve"));
      await shows(inDialog("sync-request-wrong"), "refusé : rien n'a changé");
      await has(inDialog("sync-request-approve"));
    });

    it("over a web page, the dialog takes the whole window (not the sidebar column), the window behind inert", { timeout: 180_000 }, async () => {
      const server = await startServer();
      try {
        await ask();
        await dispatch(m, { type: "openTab", windowId: (await state(m)).windows[0]!.id, url: `${server.url}/a.html` });
        await has(tid("sync-request-dialog"), 30_000);
        await waitFor(m, "return document.getElementById('ressac-sidebar').hasAttribute('full')", (v) => v === true);
        // The window behind is inert: nothing there takes the focus or a press.
        expect(await inUi(m, "return !!doc.querySelector('.window')?.inert", [])).toBe(true);
      } finally {
        server.close();
      }
    });

    it("« Refuser » hides it here; a new request from another device opens it again, never the refused one", { timeout: 180_000 }, async () => {
      const { folder } = await ask();
      await has(tid("sync-request-dialog"), 30_000);
      await click(m, inDialog("sync-request-refuse"));
      await gone(tid("sync-request-dialog"));
      // A second device asks: the engine announces the change, and the dialog shows that one, not the refused one.
      const other = createSync({ dataDir: tempDir("ressac-joiner-"), appVersion: "1.0.0", key: newStore(), apply: () => {}, pollMs: 500, device: { name: "Portable", platform: "linux" } });
      try {
        expect((await other.join(folder)).kind).toBe("joining");
        await shows(tid("sync-request-dialog"), "« Portable »", 30_000);
        expect(await inUi(m, "return doc.querySelector(arguments[0]).textContent.includes('PC de bureau')", [tid("sync-request-dialog")])).toBe(false);
      } finally {
        other.stop();
      }
    });
  });
});
