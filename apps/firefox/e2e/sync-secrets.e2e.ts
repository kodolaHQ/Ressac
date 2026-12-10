import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import { readPassport } from "./passport-file";
import { click, inUi, missingApi, waitUi } from "./ui";

// Saved passwords and the passport across devices: « Mac » is an engine in this test process that made the vault (as in
// sync-history.e2e.ts) with one login and one passport entry; the app joins it with the recovery words. Values are fake.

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
const gone = (sel: string, ms = 10_000) => waitUi(m, "return !doc.querySelector(arguments[0])", [sel], ms);
const shows = (sel: string, wanted: string, ms = 10_000) =>
  waitUi(m, "return doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ').includes(arguments[1])", [sel, wanted], ms);
const fill = (sel: string, value: string) =>
  inUi(m, "const el = doc.querySelector(arguments[0]); el.focus(); el.value = arguments[1]; el.dispatchEvent(new ui.Event('input', { bubbles: true }));", [sel, value]);

const SPACE = "s-travail";
const ORIGIN = "https://compte.example";
const MAC_GUID = "{5e1f0a00-0000-4000-8000-00000000fa4e}";
const MAC_PASS = "mac-fake-pass-81";
const MAC_EMAIL = "mac-fake-81@exemple.fr";
const day = Date.parse("2026-11-20T10:00:00.000Z");
const login = (password: string, changed: number) => ({
  origin: ORIGIN,
  formActionOrigin: ORIGIN,
  httpRealm: null,
  username: "camille-fake",
  password,
  usernameField: "",
  passwordField: "",
  timeCreated: day,
  timePasswordChanged: changed,
});
const passportEntry = (id: string, text: string) => ({ id, field: "email", value: { text }, variants: [], origins: [], how: "typed", created: "2026-11-20T10:00:00.000Z", updated: "2026-11-20T10:00:00.000Z" });

let got: SyncRecord[] = [];

/** « Mac » makes a vault with « Travail », its login and its passport e-mail in one batch, and polls it; its recovery words. */
async function macVault() {
  const root = mkdtempSync(join(tmpdir(), "ressac-sync-secrets-"));
  temps.push(root);
  const folder = join(root, "cloud");
  mkdirSync(folder);
  got = [];
  other = createSync({ dataDir: join(root, "mac"), appVersion: "1.0.0", key: newStore(), apply: (r) => got.push(...r), pollMs: 500, device: { name: "Mac", platform: "darwin" } });
  await other.enable(folder);
  await other.put([
    { kind: "space", id: SPACE, data: { name: "Travail", icon: "💼", aura: DEFAULT_AURA, profile: DEFAULT_PROFILE, order: between(null, null) } },
    { kind: "login", id: MAC_GUID, data: login(MAC_PASS, day) },
    { kind: "passport", id: `${DEFAULT_PROFILE}:mac-e1`, data: passportEntry("mac-e1", MAC_EMAIL) },
  ]);
  await other.scan();
  const words = await other.createRecovery();
  await other.start();
  return { root, folder, words };
}

async function launch(root: string, folder: string, reauth = "pass") {
  w = await launchRessac({
    env: { RESSAC_TEST_REAUTH: reauth, RESSAC_TEST_SYNC_PICK: folder, RESSAC_TEST_KEYCHAIN: join(root, "keychain"), RESSAC_TEST_PASSPORT_CIPHER: "memory", RESSAC_TEST_PASSPORT_TIMES: "600000,1500" },
  });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitUi(m, "return !!doc.querySelector('[data-testid=\"sidebar\"]')");
}

/** Réglages › Synchronisation › the folder › « Clé de secours » (as in sync-history.e2e.ts); in once « Travail » is here. `secrets`: then ticks « Mots de passe et passeport » (a joining device starts unchecked). */
async function joinWithWords(words: string[], secrets = true) {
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
  if (!secrets) return;
  await click(m, tid("sync-secrets"));
  await waitUi(m, "return doc.querySelector(arguments[0])?.checked === true", [tid("sync-secrets")]);
}

/** The saved logins of one origin, as Firefox has them. */
const saved = (origin: string) =>
  m.execute<{ guid: string; username: string; password: string }[]>(
    "return Services.logins.searchLoginsAsync({ origin: arguments[0] }).then((l) => l.map((x) => ({ guid: x.QueryInterface(Ci.nsILoginMetaInfo).guid, username: x.username, password: x.password })));",
    [origin],
  );
const passportTexts = async () => (await readPassport(w!.profile).catch(() => [])).map((e) => e.value.text);
/** « Mac » has received a record that `ok` accepts. */
const macGot = (ok: (r: SyncRecord) => boolean) => expect.poll(() => got.some(ok), { timeout: 60_000 }).toBe(true);
const dataOf = (r: SyncRecord) => (r.del ? {} : (r.data as Record<string, unknown>));

describe("sync: passwords and passport", () => {
  it("the other device's login and passport entry arrive; state.json keeps neither value in clear", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await expect.poll(passportTexts, { timeout: 60_000 }).toContain(MAC_EMAIL);
    await expect.poll(async () => (await saved(ORIGIN)).map((l) => l.password), { timeout: 60_000 }).toEqual([MAC_PASS]);
    await click(m, tid("settings-nav-passwords"));
    await has(`${tid("password-row")}[data-host="compte.example"]`);
    // The engine saves after it applies; both records are in `known` by now.
    await expect.poll(() => readFileSync(join(w!.dataDir, "sync", "state.json"), "utf8").includes(`"login/${MAC_GUID}"`), { timeout: 30_000 }).toBe(true);
    const file = readFileSync(join(w!.dataDir, "sync", "state.json"), "utf8");
    expect(file).not.toContain(MAC_PASS);
    expect(file).not.toContain(MAC_EMAIL);
  });

  it("a login added, removed here reaches the other device; its password change arrives here", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await expect.poll(async () => (await saved(ORIGIN)).length, { timeout: 60_000 }).toBe(1);

    const here = "https://ici.example";
    const guid = await m.execute<string>(
      `return (async () => {
        const l = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
        l.init(arguments[0], arguments[0], null, "ici-fake", "here-fake-pass-82", "", "");
        return (await Services.logins.addLoginAsync(l)).QueryInterface(Ci.nsILoginMetaInfo).guid;
      })();`,
      [here],
    );
    await macGot((r) => r.kind === "login" && r.id === guid && dataOf(r).origin === here);
    await m.execute("return Services.logins.searchLoginsAsync({ origin: arguments[0] }).then((l) => Services.logins.removeLoginAsync(l[0]));", [here]);
    await macGot((r) => r.kind === "login" && r.id === guid && !!r.del);

    await other!.put([{ kind: "login", id: MAC_GUID, data: login("mac-fake-pass-83", day + 3600_000) }]);
    await expect.poll(async () => (await saved(ORIGIN)).map((l) => l.password), { timeout: 60_000 }).toEqual(["mac-fake-pass-83"]);
  });

  it("a passport entry put by the other device shows here, and one saved in Réglages › Passeport reaches it", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await expect.poll(passportTexts, { timeout: 60_000 }).toContain(MAC_EMAIL);

    await other!.put([{ kind: "passport", id: `${DEFAULT_PROFILE}:mac-e2`, data: { ...passportEntry("mac-e2", "0612000084"), field: "tel", value: { text: "06 12 00 00 84" } } }]);
    await expect.poll(passportTexts, { timeout: 60_000 }).toContain("06 12 00 00 84");

    await click(m, tid("settings-nav-passport"));
    await has(tid("settings-passport"));
    await click(m, tid("passport-unlock"));
    await has(tid("passport-open"));
    await click(m, tid("passport-add"));
    await has(tid("passport-type"));
    await inUi(m, "const el = doc.querySelector(arguments[0]); el.value = 'libre'; el.dispatchEvent(new ui.Event('change', { bubbles: true }));", [tid("passport-type")]);
    await fill(tid("passport-value"), "Dossier fake 85");
    await waitUi(m, "return doc.querySelector(arguments[0])?.disabled === false", [tid("passport-save")]);
    await click(m, tid("passport-save"));
    await gone(tid("passport-editor"));
    await macGot((r) => r.kind === "passport" && r.id.startsWith(`${DEFAULT_PROFILE}:`) && (dataOf(r).value as { text?: string })?.text === "Dossier fake 85");
  });

  it("a joining device starts with its passwords box unchecked: nothing comes in until it is ticked", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words, false);
    expect(await inUi(m, "return doc.querySelector(arguments[0])?.checked", [tid("sync-secrets")])).toBe(false);
    await has(tid("sync-experimental"));
    // « Must not happen » window, started once the spaces (sent with the login and the passport) are here.
    await new Promise((r) => setTimeout(r, 2000));
    expect(await saved(ORIGIN)).toEqual([]);
    expect(await passportTexts()).not.toContain(MAC_EMAIL);
    await click(m, tid("sync-secrets"));
    await expect.poll(async () => (await saved(ORIGIN)).map((l) => l.password), { timeout: 60_000 }).toEqual([MAC_PASS]);
    await expect.poll(passportTexts, { timeout: 60_000 }).toContain(MAC_EMAIL);
  });

  it("Touch ID refused: the passwords box stays unchecked and nothing comes in", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder, "fail");
    await joinWithWords(words, false);
    await click(m, tid("sync-secrets"));
    // Refused a second time, and waited for: the click's own refusal is over too.
    await inUi(m, "return ui.ressac.settings.sync.secrets(true).then(() => true)");
    // « Must not happen » window, started after the refusal.
    await new Promise((r) => setTimeout(r, 2000));
    expect(await inUi(m, "return doc.querySelector(arguments[0])?.checked", [tid("sync-secrets")])).toBe(false);
    expect(await saved(ORIGIN)).toEqual([]);
  });

  it("a primary password here: the pane says so and the other device's login stays out", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    const here = "https://ici.example";
    // Saved before the primary password is set: it must never leave either.
    await m.execute(
      `return (async () => {
        const l = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
        l.init(arguments[0], arguments[0], null, "ici-fake", "here-fake-pass-87", "", "");
        await Services.logins.addLoginAsync(l);
      })();`,
      [here],
    );
    await m.execute(`Cc["@mozilla.org/security/internalkeytoken;1"].createInstance(Ci.nsIPKCS11Token).changePassword("", "primary-fake-86");`);
    await joinWithWords(words);
    await has(tid("sync-passwords-primary"), 30_000);
    // The passport entry came in the login's batch: after it, the login would have come too.
    await expect.poll(passportTexts, { timeout: 60_000 }).toContain(MAC_EMAIL);
    // « Must not happen » window, started after that batch: the login bridge is its own chain, it could still be
    // writing Mac's login or putting the local one (Mac polls every 500 ms).
    await new Promise((r) => setTimeout(r, 2000));
    expect(await saved(ORIGIN)).toEqual([]);
    expect(got.some((r) => r.kind === "login" && !r.del && dataOf(r).origin === here)).toBe(false);
  });
});
