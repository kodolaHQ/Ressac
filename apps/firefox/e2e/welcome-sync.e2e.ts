import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserState } from "../shared/model";
import { createSync } from "../host/sync/engine";
import { newStore } from "../test/sync/harness";
import { waitFor, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { click, inUi, missingApi, waitUi } from "./ui";

// The welcome's « J'ai déjà Ressac sur un autre appareil »: a vault made by this test process (another device), joined
// from the welcome. The folder comes through RESSAC_TEST_SYNC_PICK, the keyring goes to a file (RESSAC_TEST_KEYCHAIN).

let w: LaunchedRessac | undefined;
let m: Marionette;
// The other devices' folders, removed once the app that used them is closed.
const roots: string[] = [];
afterEach(async () => {
  try {
    if (w) expect(await missingApi(m)).toEqual([]);
  } finally {
    await w?.close();
    w = undefined;
    for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
  }
});

const NO_WEB = { "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 1, "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 1 };
const LAYER = '[data-testid="welcome-layer"]';
const tid = (id: string) => `[data-testid="${id}"]`;
const has = (id: string, ms = 10_000) => waitUi(m, "return !!doc.querySelector(arguments[0])", [tid(id)], ms);
const shows = (id: string, wanted: string, ms = 10_000) =>
  waitUi(m, "return doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ').includes(arguments[1])", [tid(id), wanted], ms);
const press = (id: string) => click(m, `${LAYER} ${tid(id)}`);
const fillAll = (id: string, words: string[]) =>
  inUi(m, "const f = doc.querySelector(arguments[0]); f.focus(); f.value = arguments[1]; f.dispatchEvent(new ui.Event('input', { bubbles: true }));", [tid(id), words.join(" ")]);
/** The page shown, once one is (welcome-N), other than `not`: pages fade in and out. */
const pageAfter = (not = "") => waitUi<string>(m, "const id = doc.querySelector(arguments[0])?.dataset.testid; return id !== arguments[1] && id", [`${LAYER} section.page`, not]);

/** A vault in a new folder, made by another device with these settings; its recovery words. `keep` leaves that device running (to approve). */
async function otherDevice(settings: Record<string, unknown>, keep = false) {
  const root = mkdtempSync(join(tmpdir(), "ressac-welcome-sync-"));
  roots.push(root);
  const folder = join(root, "cloud");
  mkdirSync(folder);
  const other = createSync({ dataDir: join(root, "other"), appVersion: "1.0.0", key: newStore(), apply: () => {}, pollMs: keep ? 500 : 60_000, device: { name: "Mac", platform: "darwin" } });
  await other.enable(folder);
  await other.put(Object.entries(settings).map(([id, data]) => ({ kind: "setting", id, data })));
  await other.scan();
  const words = await other.createRecovery();
  if (!keep) other.stop();
  return { root, folder, words, other };
}

async function launch(root: string, folder: string, o: { ai?: boolean } = {}) {
  w = await launchRessac({
    env: { RESSAC_SKIP_WELCOME: "0", RESSAC_OLLAMA_URL: "http://127.0.0.1:9", RESSAC_EMBED_URL: "http://127.0.0.1:9", RESSAC_TEST_SYNC_PICK: folder, RESSAC_TEST_KEYCHAIN: join(root, "keychain"), RESSAC_TEST_REAUTH: "pass" },
    prefs: NO_WEB,
    ai: o.ai ?? false,
  });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
}
const session = (): Partial<BrowserState> => {
  try {
    return JSON.parse(readFileSync(join(w!.dataDir, "session.json"), "utf8"));
  } catch {
    return {};
  }
};
const saved = (ok: (s: Partial<BrowserState>) => boolean) => waitFor(m, "return true", () => ok(session()), 15_000);

/** From the first page through the recovery words, to the sidebar page with the other device's settings. */
async function joinWithWords(words: string[]) {
  await has("welcome-1");
  // A real button beside « Commencer », not a quiet link.
  expect(await inUi(m, "return doc.querySelector(arguments[0]).classList.contains('quiet')", [`${LAYER} ${tid("welcome-sync")}`])).toBe(false);
  await press("welcome-sync");
  await has("welcome-10");
  await press("sync-join-pick");
  await press("sync-recover-open");
  await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 24", [tid("sync-recover-word")]);
  await fillAll("sync-recover-word", words);
  await press("sync-recover");
  await has("welcome-3", 30_000);
  await shows("welcome-synced", "Réglages repris de votre autre appareil");
}

describe("welcome: joining an existing Ressac", () => {
  it("with the recovery words takes the other device's settings and skips their pages", { timeout: 180_000 }, async () => {
    const { root, folder, words } = await otherDevice({ engine: "brave", appearance: "dark" });
    await launch(root, folder);
    await joinWithWords(words);
    const seen = new Set<string>();
    for (let now = await pageAfter(); ; now = await pageAfter(now)) {
      seen.add(now);
      if (now === "welcome-7") break;
      await press("welcome-next");
    }
    for (const skipped of ["welcome-2", "welcome-8", "welcome-9", "welcome-4"]) expect(seen.has(skipped)).toBe(false);
    await press("welcome-finish");
    await saved((s) => s.settings?.onboarded === true);
    expect(session().settings).toMatchObject({ engine: "brave", appearance: "dark" });
  });

  it("settings with AI on arriving during the welcome keep the full welcome, with this machine's pages", { timeout: 180_000 }, async () => {
    const { root, folder, words } = await otherDevice({ aiEnabled: true });
    await launch(root, folder, { ai: false });
    await joinWithWords(words);
    await press("welcome-next");
    // This machine's own page (Docker), not the AI-only setup in place of the welcome.
    await has("welcome-5", 15_000);
  });

  it("« Continuer sans attendre » while joining by code goes on with the normal pages; settings arriving later keep the other device's engine", { timeout: 180_000 }, async () => {
    const { root, folder, other } = await otherDevice({ engine: "brave" }, true);
    try {
      await launch(root, folder);
      await has("welcome-1");
      await press("welcome-sync");
      await press("sync-join-pick");
      await press("sync-join");
      const code = await waitUi<string>(m, "const c = doc.querySelector(arguments[0])?.textContent ?? ''; return /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(c) && c", [`${LAYER} ${tid("sync-code")}`], 30_000);
      await has("sync-joining-waiting");
      await press("welcome-sync-later");
      await has("welcome-2");
      // The other device approves while this one goes through the normal pages.
      const [request] = await other.requests();
      expect(await other.approve(request!.id, code)).toBe("ok");
      await waitFor(m, `return (async () => (await ChromeUtils.importESModule("chrome://browser/content/ressac/store.sys.mjs").ready).state.syncedSettingsArrived)();`, (v) => v === true, 60_000);
      for (let now = await pageAfter(); ; now = await pageAfter(now)) {
        if (now === "welcome-7") break;
        if (now === "welcome-4") await press("welcome-tier-browser");
        await press("welcome-next");
      }
      await press("welcome-finish");
      await saved((s) => s.settings?.onboarded === true);
      expect(session().settings?.engine).toBe("brave");
    } finally {
      other.stop();
    }
  });
});
