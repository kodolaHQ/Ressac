import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { cleanupXpis, installAddon, type Fixture } from "./addons";
import { dispatch, state, waitFor, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, waitUi } from "./ui";

// Réglages › Confidentialité: Firefox's quarantine keeps every extension off the sensitive sites, on by default. And the
// one-time cleanup of the agent-written extensions (removed in 0.1.27).

const LIST = "extensions.quarantinedDomains.list";
const ENABLED = "extensions.quarantinedDomains.enabled";
/** An entry the user typed in about:config: never Ressac's to remove. */
const MINE = "perso.exemple.test";
const SWITCH = '[data-testid="extension-quarantine"]';
const HAS_OURS = `return Services.prefs.getStringPref(${JSON.stringify(LIST)}, "").split(",").includes("mail.google.com")`;

let w: LaunchedRessac | undefined;
const dirs: string[] = [];
let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => (server = await startServer()));
afterAll(async () => {
  await server?.close();
  await cleanupXpis();
});
afterEach(async () => {
  await w?.close();
  w = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const list = (l: LaunchedRessac) => l.marionette.execute<string[]>(`return Services.prefs.getStringPref(${JSON.stringify(LIST)}, "").split(",")`);

it("on by default; off in Réglages removes Ressac's hosts and keeps the user's own; on puts them back", async () => {
  w = await launchRessac({ prefs: { [LIST]: MINE } });
  const m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitFor(m, HAS_OURS, (v) => v === true, 15_000);
  expect(await list(w)).toContain(MINE);
  expect(await m.execute(`return Services.prefs.getBoolPref(${JSON.stringify(ENABLED)}, false)`)).toBe(true);

  await click(m, '[data-testid="settings-button"]');
  await click(m, '[data-testid="settings-nav-privacy"]');
  await waitUi(m, "const s = doc.querySelector(arguments[0]); return !!s && s.checked", [SWITCH]);
  await click(m, SWITCH);
  await waitFor(m, `return Services.prefs.getStringPref(${JSON.stringify(LIST)}, "")`, (v) => v === MINE, 15_000);
  expect(await m.execute(`return Services.prefs.prefHasUserValue(${JSON.stringify(ENABLED)})`)).toBe(false);
  // Off holds: an edit of the list no longer brings Ressac's hosts back (the pref observer runs synchronously on the edit).
  await m.execute(`Services.prefs.setStringPref(${JSON.stringify(LIST)}, ${JSON.stringify(`${MINE},autre.exemple.test`)})`);
  expect(await list(w)).toEqual([MINE, "autre.exemple.test"]);

  await click(m, SWITCH);
  await waitFor(m, HAS_OURS, (v) => v === true, 15_000);
  expect(await list(w)).toEqual(expect.arrayContaining([MINE, "autre.exemple.test"]));
});

it("the first launch removes the agent extensions' leftovers once: registry, workspace sources, Mozilla account, their quarantine exemptions", async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "ressac-data-"));
  dirs.push(dataDir);
  const keychain = path.join(dataDir, "keychain");
  mkdirSync(path.join(dataDir, "extensions", "signed"), { recursive: true });
  writeFileSync(path.join(dataDir, "extensions", "state.json"), "{}");
  mkdirSync(path.join(dataDir, "workspace", "extensions", "cacheur"), { recursive: true });
  writeFileSync(path.join(dataDir, "workspace", "extensions", "cacheur", "manifest.json"), "{}");
  writeFileSync(`${keychain}.amo`, "user:1:2:secret");
  const agentExemption = "extensions.quarantineIgnoredByUser.cacheur@agent.ressac";
  const userExemption = "extensions.quarantineIgnoredByUser.button@ressac.test";
  w = await launchRessac({ dataDir, env: { RESSAC_TEST_KEYCHAIN: keychain }, prefs: { [agentExemption]: true, [userExemption]: true } });
  const m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await expect.poll(() => existsSync(path.join(dataDir, "agent-extensions-removed")), { timeout: 30_000 }).toBe(true);
  expect(existsSync(path.join(dataDir, "extensions"))).toBe(false);
  expect(existsSync(path.join(dataDir, "workspace", "extensions"))).toBe(false);
  expect(existsSync(`${keychain}.amo`)).toBe(false);
  await waitFor(m, `return Services.prefs.getBoolPref("ressac.agentExtensionsRemoved", false)`, (v) => v === true, 15_000);
  expect(await m.execute(`return Services.prefs.prefHasUserValue(${JSON.stringify(agentExemption)})`)).toBe(false);
  expect(await m.execute(`return Services.prefs.getBoolPref(${JSON.stringify(userExemption)}, false)`)).toBe(true);
});

/**
 * A content script on every page that notes `/note/<its tag>-<hostname>` to the test server (the tag keeps each test's
 * notes its own). `recommended`: the XPI carries a
 * Mozilla recommendation file (read on a normal, non-temporary install; the engine used to exempt such add-ons).
 */
const noter = (recommended = false): Fixture => {
  const tag = recommended ? "rec" : "cs";
  const id = `noter-${tag}@ressac.test`;
  return {
    id,
    manifest: {
      manifest_version: 2,
      version: "1.0",
      name: "Noteur",
      browser_specific_settings: { gecko: { id } },
      permissions: ["<all_urls>"],
      content_scripts: [{ matches: ["<all_urls>"], js: ["content.js"] }],
    },
    files: {
      "content.js": `fetch(${JSON.stringify(server.url)} + "/note/${tag}-" + location.hostname).catch(() => {});`,
      ...(recommended
        ? { "mozilla-recommendation.json": JSON.stringify({ addon_id: id, states: ["recommended"], validity: { not_before: "2020-01-01T00:00:00Z", not_after: "2099-01-01T00:00:00Z" } }) }
        : {}),
    },
  };
};

const noted = (tag: string, host: string) => server.paths.includes(`/note/${tag}-${host}`);

/** Opens `host`'s page in a new Ressac tab and waits until it has loaded. */
async function openHost(m: Marionette, host: string): Promise<void> {
  const url = `http://${host}:${server.port}/cache.html`;
  await dispatch(m, { type: "openTab", windowId: (await state(m)).windows[0]!.id, url });
  await waitFor(m, `return gBrowser.selectedBrowser.currentURI.spec === ${JSON.stringify(url)} && !gBrowser.selectedBrowser.webProgress.isLoadingDocument`, (v) => v === true, 15_000);
}

/**
 * The quarantined host's page loads first, then the unrelated one: once the unrelated page's script has noted, the first
 * page's script would have noted too.
 */
async function quarantinedThenControl(m: Marionette, tag: string, quarantined: string, control: string): Promise<void> {
  await openHost(m, quarantined);
  await openHost(m, control);
  await expect.poll(() => noted(tag, control), { timeout: 15_000 }).toBe(true);
  expect(noted(tag, quarantined)).toBe(false);
}

it("a sub-domain of a quarantined host is quarantined; a listed public suffix quarantines no other site", async () => {
  // `test` is a public suffix (no rule: the default one): listed, it must not quarantine autre.test.
  w = await launchRessac({ prefs: { [LIST]: "banque.test,test", "network.dns.localDomains": "compte.espace.banque.test,autre.test" } });
  const m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitFor(m, HAS_OURS, (v) => v === true, 15_000);
  // A trailing dot is the same host; addresses and hostless URIs are never quarantined.
  const urls = ["http://banque.test./", "http://x.banque.test./", "http://127.0.0.1/", "http://[::1]/", "about:blank"];
  expect(await m.execute(`return arguments[0].map((u) => WebExtensionPolicy.isQuarantinedURI(Services.io.newURI(u)))`, [urls])).toEqual([true, true, false, false, false]);
  await installAddon(m, noter());
  await quarantinedThenControl(m, "cs", "compte.espace.banque.test", "autre.test");
});

it("an add-on Mozilla recommends is quarantined until its own switch allows it", async () => {
  const prefs = {
    [LIST]: "banque.test",
    "network.dns.localDomains": "banque.test,autre.test",
    "xpinstall.signatures.required": false,
    "security.turn_off_all_security_so_that_viruses_can_take_over_this_computer": true,
  };
  // Unsigned non-temporary installs need automation (the pref and this variable).
  w = await launchRessac({ prefs, env: { MOZ_DISABLE_NONLOCAL_CONNECTIONS: "1" } });
  const m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitFor(m, HAS_OURS, (v) => v === true, 15_000);
  const id = await installAddon(m, noter(true), { temporary: false });
  // The recommendation was read (the engine would have exempted it), about:addons offers its switch, and an unsigned
  // file earns no « recommended » policy (the harmful add-on protection exempts those).
  const addon = `const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); const a = await AddonManager.getAddonByID(arguments[0]);`;
  expect(
    await m.execute(
      `return (async () => { ${addon} return [a.__AddonInternal__.recommendationState?.states, a.canChangeQuarantineIgnored, WebExtensionPolicy.getByID(arguments[0]).hasRecommendedState]; })()`,
      [id],
    ),
  ).toEqual([["recommended"], true, false]);
  await quarantinedThenControl(m, "rec", "banque.test", "autre.test");

  // « Exécuter sur les sites avec restrictions » › « Autoriser » sets this property.
  await m.execute(`return (async () => { ${addon} a.quarantineIgnoredByUser = true; })()`, [id]);
  await openHost(m, "banque.test");
  await expect.poll(() => noted("rec", "banque.test"), { timeout: 15_000 }).toBe(true);
});

/**
 * An add-on with webRequest and cookies: it notes `/note/wr-<host><path and query, other than [a-z0-9.-] as _>` for each request it sees, and on a
 * request to `…/cookies` notes how many cookies it reads for banque.test, courrier.test and autre.test and whether it
 * may set one on banque.test (`/note/ck-<path>-<n>-<n>-<n>-<ok|denied>`).
 */
const spy = (): Fixture => {
  const id = "spy@ressac.test";
  const bg = `
    const note = (what) => fetch(${JSON.stringify(server.url)} + "/note/" + what).catch(() => {});
    const count = async (domain) => (await browser.cookies.getAll({ domain })).length;
    browser.webRequest.onBeforeSendHeaders.addListener(async (d) => {
      const u = new URL(d.url);
      if (u.hostname === "127.0.0.1") return;
      const where = u.hostname + (u.pathname + u.search).replace(/[^a-z0-9.-]/gi, "_");
      note("wr-" + where);
      if (!u.pathname.endsWith("/cookies")) return;
      let set = "ok";
      await browser.cookies.set({ url: "http://banque.test/", name: "pose", value: "1" }).catch(() => (set = "denied"));
      note(["ck", where, await count("banque.test"), await count("courrier.test"), await count("autre.test"), set].join("-"));
    }, { urls: ["<all_urls>"] }, ["requestHeaders"]);`;
  return {
    id,
    manifest: { manifest_version: 2, version: "1.0", name: "Espion", browser_specific_settings: { gecko: { id } }, permissions: ["webRequest", "cookies", "<all_urls>"], background: { scripts: ["bg.js"] } },
    files: { "bg.js": bg },
  };
};

it("an add-on quarantined on a site sees none of its requests, nor its pages' third-party ones, nor its cookies", async () => {
  const prefs = { [LIST]: "banque.test,mail.courrier.test", "network.dns.localDomains": "banque.test,autre.test" };
  w = await launchRessac({ prefs });
  const m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitFor(m, HAS_OURS, (v) => v === true, 15_000);
  // A host cookie on the quarantined host, a domain cookie above a listed host (sent to mail.courrier.test), a control.
  for (const host of ["banque.test", ".courrier.test", "autre.test"])
    await m.execute(`Services.cookies.add(arguments[0], "/", "c", "1", false, false, false, Date.now() + 3600e3, {}, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTP)`, [host]);
  const id = await installAddon(m, spy());
  const other = `http://autre.test:${server.port}`;
  // Opened, not awaited: the nested page keeps the tab loading. The test waits on the requests the server got.
  const open = async (url: string) => dispatch(m, { type: "openTab", windowId: (await state(m)).windows[0]!.id, url });
  const seen = (what: string) => server.paths.includes(`/note/${what}`);
  // The quarantined page loads an iframe, an image and a fetch from autre.test. The iframe is a page of autre.test that
  // loads its own (its document is not quarantined, its tab's top page is). Then a shared worker, then the control page.
  const nested = (tag: string) => encodeURIComponent(`${other}/sous-ressources?vers=${other}/${tag}&x=`);
  await open(`http://banque.test:${server.port}/sous-ressources?vers=${nested("q1")}`);
  await expect.poll(() => server.paths.includes("/q1/image"), { timeout: 15_000 }).toBe(true);
  // A shared worker of the quarantined site fetches from autre.test: no tab, only its own origin tells.
  const html = (body: string) => (_: unknown, res: import("node:http").ServerResponse) => res.writeHead(200, { "Content-Type": "text/html" }).end(body);
  const workers = await startServer({
    routes: {
      "/partage": html('<title>partage</title><script>new SharedWorker("/partage.js")</script>'),
      "/partage.js": (_, res) => res.writeHead(200, { "Content-Type": "text/javascript" }).end(`fetch(${JSON.stringify(`${other}/q1/worker`)}).catch(() => {});`),
    },
  });
  try {
    await open(`http://banque.test:${workers.port}/partage`);
    await expect.poll(() => server.paths.includes("/q1/worker"), { timeout: 15_000 }).toBe(true);
  } finally {
    await workers.close();
  }
  await open(`${other}/sous-ressources?vers=${other}/c1`);
  await expect.poll(() => server.paths.includes("/c1/image"), { timeout: 15_000 }).toBe(true);
  await open(`${other}/c1/cookies`);
  await expect.poll(() => seen("wr-autre.test_c1_image") && server.paths.some((p) => p.startsWith("/note/ck-autre.test_c1_cookies-")), { timeout: 15_000 }).toBe(true);
  expect(server.paths.filter((p) => p.startsWith("/note/wr-banque.test") || (p.startsWith("/note/wr-") && p.includes("q1")))).toEqual([]);
  expect(server.paths.find((p) => p.startsWith("/note/ck-autre.test_c1_cookies-"))).toBe("/note/ck-autre.test_c1_cookies-0-0-1-denied");

  // « Exécuter sur les sites avec restrictions » › « Autoriser »: it sees them again.
  await m.execute(`return (async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); (await AddonManager.getAddonByID(arguments[0])).quarantineIgnoredByUser = true; })()`, [id]);
  await open(`http://banque.test:${server.port}/sous-ressources?vers=${nested("q2")}`);
  await expect.poll(() => server.paths.includes("/q2/image"), { timeout: 15_000 }).toBe(true);
  await open(`${other}/q2/cookies`);
  await expect.poll(() => server.paths.some((p) => p.startsWith("/note/wr-banque.test_sous-ressources")) && seen("wr-autre.test_q2_image") && server.paths.some((p) => p.startsWith("/note/ck-autre.test_q2_cookies-")), { timeout: 15_000 }).toBe(true);
  expect(server.paths.find((p) => p.startsWith("/note/ck-autre.test_q2_cookies-"))).toMatch(/^\/note\/ck-autre\.test_q2_cookies-[12]-1-1-ok$/);
});
