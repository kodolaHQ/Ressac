import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_AURA } from "../shared/aura";
import { DEFAULT_PROFILE } from "../shared/model";
import type { SyncRecord } from "../shared/sync";
import { between } from "../core/sync/order";
import { createSync, type Sync } from "../host/sync/engine";
import { newStore } from "../test/sync/harness";
import { waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { click, inUi, missingApi, waitUi } from "./ui";

// Site decisions across devices: « Mac » is an engine in this test process that made the vault (as in
// sync-secrets.e2e.ts) with « Travail » and two decisions; the app joins it with the recovery words.

const STORE = "chrome://browser/content/ressac/store.sys.mjs";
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
const CAM = "https://cam.example";
const NOTIF = "https://notif.example";
const GEO = "https://geo.example";
const LAB = "s-labo";
const LAB_PROFILE = "p-labo";
const rid = (origin: string, perm: string) => `${DEFAULT_PROFILE}|${origin}|${perm}`;

let got: SyncRecord[] = [];

/** « Mac » makes a vault with « Travail », a camera allowed and notifications refused, and polls it; its recovery words. */
async function macVault() {
  const root = mkdtempSync(join(tmpdir(), "ressac-sync-perms-"));
  temps.push(root);
  const folder = join(root, "cloud");
  mkdirSync(folder);
  got = [];
  other = createSync({ dataDir: join(root, "mac"), appVersion: "1.0.0", key: newStore(), apply: (r) => got.push(...r), pollMs: 500, device: { name: "Mac", platform: "darwin" } });
  await other.enable(folder);
  await other.put([
    { kind: "space", id: SPACE, data: { name: "Travail", icon: "💼", aura: DEFAULT_AURA, profile: DEFAULT_PROFILE, order: between(null, null) } },
    { kind: "site-permission", id: rid(CAM, "media-camera"), data: { value: "allow" } },
    { kind: "site-permission", id: rid(NOTIF, "notifications"), data: { value: "deny" } },
    { kind: "site-permission", id: rid(GEO, "geolocation"), data: { value: "allow" } },
    // « Labo », a public space with its own login profile: never opened on the joining device.
    { kind: "space", id: LAB, data: { name: "Labo", icon: "🧪", aura: DEFAULT_AURA, profile: LAB_PROFILE, order: between(between(null, null), null) } },
    { kind: "site-permission", id: `${LAB_PROFILE}|${CAM}|media-camera`, data: { value: "allow" } },
  ]);
  await other.scan();
  const words = await other.createRecovery();
  await other.start();
  return { root, folder, words };
}

async function launch(root: string, folder: string) {
  w = await launchRessac({ env: { RESSAC_TEST_REAUTH: "pass", RESSAC_TEST_SYNC_PICK: folder, RESSAC_TEST_KEYCHAIN: join(root, "keychain") } });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitUi(m, "return !!doc.querySelector('[data-testid=\"sidebar\"]')");
}

/** Réglages › Synchronisation › the folder › « Clé de secours » (as in sync-secrets.e2e.ts); in once « Travail » is here. */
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

/**
 * A site asks for `kind` in the default profile through the permission module (as a page's request does) and the user
 * answers its banner question; resolves once the module has the answer.
 */
const decide = (origin: string, kind: string, d: "allow" | "deny") =>
  m.execute(
    `return (async () => {
      const s = await ChromeUtils.importESModule("${STORE}").ready;
      const asked = s.sitePermissions.handle({ tabId: null, windowId: null, profile: "default", origin: arguments[0], kind: arguments[1] });
      while (!s.questions.pending().some((q) => q.origin === arguments[0])) await new Promise((r) => setTimeout(r, 20));
      s.questions.answer(s.questions.pending().find((q) => q.origin === arguments[0]).id, arguments[2]);
      await asked;
    })();`,
    [origin, kind, d],
  );
const decisions = (profile = "default") =>
  m.execute<Record<string, string>>(`return (async () => (await ChromeUtils.importESModule("${STORE}").ready).sitePermissions.decisions(arguments[0]))();`, [profile]);
/** Firefox's own permission for the origin in the default container: 1 allow, 2 deny, 0 none. */
const inFirefox = (origin: string, type: string) =>
  m.execute<number>("return Services.perms.testExactPermissionFromPrincipal(Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(arguments[0]), {}), arguments[1]);", [origin, type]);
/** « Mac » has received a record that `ok` accepts. */
const macGot = (ok: (r: SyncRecord) => boolean) => expect.poll(() => got.some(ok), { timeout: 60_000 }).toBe(true);
const value = (r: SyncRecord) => (r.del ? undefined : (r.data as { value?: string }).value);

describe("sync: site permissions", () => {
  it("link: the vault's decisions apply here and in Firefox; allow against deny ends deny on both devices", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    // Before the link: notifications allowed here (the vault refuses them), location refused here (the vault allows it).
    await decide(NOTIF, "notifications", "allow");
    await decide(GEO, "geolocation", "deny");
    await joinWithWords(words);
    await expect.poll(() => decisions(), { timeout: 60_000 }).toEqual({ [`${NOTIF} notifications`]: "deny", [`${GEO} geolocation`]: "deny", [`${CAM} media-camera`]: "allow" });
    expect(await inFirefox(CAM, "camera")).toBe(1);
    expect(await inFirefox(NOTIF, "desktop-notification")).toBe(2);
    expect(await inFirefox(GEO, "geo")).toBe(2);
    // Mac's allow became a deny in the vault; its deny was never turned into an allow.
    await macGot((r) => r.id === rid(GEO, "geolocation") && value(r) === "deny");
    expect(got.some((r) => r.id === rid(NOTIF, "notifications") && value(r) === "allow")).toBe(false);
  });

  it("a decision put by the other device applies here; one made here and « Oublier » reach it", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await expect.poll(async () => (await decisions())[`${CAM} media-camera`], { timeout: 60_000 }).toBe("allow");

    await other!.put([{ kind: "site-permission", id: rid(CAM, "media-micro"), data: { value: "allow" } }]);
    await expect.poll(async () => (await decisions())[`${CAM} media-micro`], { timeout: 60_000 }).toBe("allow");
    await expect.poll(() => inFirefox(CAM, "microphone"), { timeout: 10_000 }).toBe(1);

    const here = "https://ici.example";
    await decide(here, "midi", "deny");
    await macGot((r) => r.id === rid(here, "midi") && value(r) === "deny");
    await m.execute(`return (async () => (await ChromeUtils.importESModule("${STORE}").ready).sitePermissions.forget("default", arguments[0]))();`, [here]);
    await macGot((r) => r.id === rid(here, "midi") && !!r.del);
  });

  it("a space never opened here: its decisions wait for its container, then land as its first tab opens", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await expect.poll(async () => (await decisions())[`${CAM} media-camera`], { timeout: 60_000 }).toBe("allow");
    // Synced in the same batch as the default profile's: none written, no container made for it.
    expect(await decisions(LAB_PROFILE)).toEqual({});
    expect(await m.execute(`return ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs").ContextualIdentityService.getPrivateIdentity("userContextIdInternal.webaios-${LAB_PROFILE}") ?? null;`)).toBeNull();
    await m.execute(
      `return (async () => {
        const s = await ChromeUtils.importESModule("${STORE}").ready;
        const windowId = s.state.windows[0].id;
        s.dispatch({ type: "activateSpace", windowId, id: arguments[0] });
        s.dispatch({ type: "openTab", windowId, url: "about:blank" });
      })();`,
      [LAB],
    );
    await expect.poll(() => decisions(LAB_PROFILE), { timeout: 60_000 }).toEqual({ [`${CAM} media-camera`]: "allow" });
  });

  it("Réglages › Confidentialité open: a decision arriving from the other device shows in its list", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await click(m, tid("settings-nav-privacy"));
    await shows(tid("grant-row"), "cam.example", 60_000);
    await other!.put([{ kind: "site-permission", id: rid("https://nouveau.example", "notifications"), data: { value: "allow" } }]);
    await waitUi(m, "return [...doc.querySelectorAll(arguments[0])].some((r) => r.textContent.includes('nouveau.example'))", [tid("grant-row")], 60_000);
  });
});
