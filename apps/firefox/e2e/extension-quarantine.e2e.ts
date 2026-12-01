import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { button, cleanupXpis, installAddon, type Fixture } from "./addons";
import { dispatch, state, waitFor, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, inUi, waitUi } from "./ui";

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

it("the button of an add-on stopped on the displayed site is dimmed, locked, without badge, with how to allow it; its popup still opens", async () => {
  const id = "button@ressac.test";
  const prefs = { [LIST]: "banque.test", "network.dns.localDomains": "banque.test,autre.test", "ressac.extensions.pinned": JSON.stringify([id]) };
  w = await launchRessac({ prefs });
  const m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await installAddon(m, button({ badge: "3" }));
  const BTN = `[data-testid="extensions-bar"] [data-testid="action-extension"][data-id="${id}"]`;
  const TIP =
    "Bouton de test est arrêtée sur ce site sensible. Pour l'autoriser : Gérer les extensions › « … » sur l'extension › « Gérer » › « Exécuter sur les sites avec restrictions » › « Autoriser ».";
  /** Waits until the bar's button is in the wanted state: its class, tooltip, badge and the window's answer agree. */
  const stopped = (want: boolean) =>
    waitUi(
      m,
      `const b = doc.querySelector(arguments[0]);
       if (!b || b.disabled) return false;
       const api = window.ressacWindow.addons.buttons().find((x) => x.id === arguments[1]);
       const ok = b.classList.contains("stopped") === arguments[2] && !!b.querySelector(".badge") === !arguments[2] && api.stopped === arguments[2];
       return ok && b.title === (arguments[2] ? arguments[3] : "Bouton de test");`,
      [BTN, id, want, TIP],
      15_000,
    );

  // Positive control: on a normal site, nothing is stopped and the badge shows.
  await openHost(m, "autre.test");
  await stopped(false);
  await openHost(m, "banque.test");
  await stopped(true);
  // The lock is shown, the icon dimmed (computed once the transition ran).
  await waitUi(
    m,
    `const b = doc.querySelector(arguments[0]); const cs = (e) => doc.defaultView.getComputedStyle(e);
     return cs(b.querySelector(".stop")).opacity === "1" && cs(b.querySelector(".icon")).opacity === "0.45" && cs(b.querySelector(".icon")).filter.includes("grayscale");`,
    [BTN],
  );
  expect(await inUi(m, `return doc.querySelector(arguments[0]).getAttribute("aria-label")`, [BTN])).toBe(TIP);

  // A tab switch back to the normal site, then to the quarantined one.
  const tabOf = async (host: string) => Object.values((await state(m)).tabs).find((t) => t.url.includes(`//${host}:`))!.id;
  await dispatch(m, { type: "activateTab", id: await tabOf("autre.test") });
  await stopped(false);
  await dispatch(m, { type: "activateTab", id: await tabOf("banque.test") });
  await stopped(true);

  // Its popup still opens.
  await click(m, BTN);
  await waitFor(m, `const p = document.querySelector("browser.webextension-popup-browser"); return p?.contentTitle === "Popup de test prête" && p.closest("panel")?.state === "open"`, (v) => v === true, 15_000);
  await m.execute(`document.querySelector("browser.webextension-popup-browser")?.closest("panel")?.hidePopup()`);

  // The add-on's own switch (« Autoriser » sets this pref), then the host leaving the list, each lift it on the same page.
  const exempt = `extensions.quarantineIgnoredByUser.${id}`;
  await m.execute(`Services.prefs.setBoolPref(arguments[0], true)`, [exempt]);
  await stopped(false);
  await m.execute(`Services.prefs.clearUserPref(arguments[0])`, [exempt]);
  await stopped(true);
  const setList = (f: string) => m.execute(`const p = arguments[0]; Services.prefs.setStringPref(p, (${f})(Services.prefs.getStringPref(p, "").split(",")).join(","))`, [LIST]);
  await setList(`(l) => l.filter((h) => h !== "banque.test")`);
  await stopped(false);
  await setList(`(l) => [...l, "banque.test"]`);
  await stopped(true);

  // A navigation in the tab to the normal site.
  const url = `http://autre.test:${server.port}/cache.html?nav`;
  await m.execute(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() })`, [url]);
  await stopped(false);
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
      // A blob: page the quarantined site opens has no host: an autre.test frame in it loads its own.
      "/releve-cadre": html(
        `<script>location.href = URL.createObjectURL(new Blob([${JSON.stringify(`<title>releve</title><iframe src="${other}/sous-ressources?vers=${other}/b1"></iframe>`)}], { type: "text/html" }))</script>`,
      ),
    },
  });
  try {
    await open(`http://banque.test:${workers.port}/partage`);
    await expect.poll(() => server.paths.includes("/q1/worker"), { timeout: 15_000 }).toBe(true);
    await open(`http://banque.test:${workers.port}/releve-cadre`);
    await expect.poll(() => server.paths.includes("/b1/image"), { timeout: 15_000 }).toBe(true);
  } finally {
    await workers.close();
  }
  await open(`${other}/sous-ressources?vers=${other}/c1`);
  await expect.poll(() => server.paths.includes("/c1/image"), { timeout: 15_000 }).toBe(true);
  await open(`${other}/c1/cookies`);
  await expect.poll(() => seen("wr-autre.test_c1_image") && server.paths.some((p) => p.startsWith("/note/ck-autre.test_c1_cookies-")), { timeout: 15_000 }).toBe(true);
  expect(server.paths.filter((p) => p.startsWith("/note/wr-banque.test") || (p.startsWith("/note/wr-") && (p.includes("q1") || p.includes("b1"))))).toEqual([]);
  expect(server.paths.find((p) => p.startsWith("/note/ck-autre.test_c1_cookies-"))).toBe("/note/ck-autre.test_c1_cookies-0-0-1-denied");

  // « Exécuter sur les sites avec restrictions » › « Autoriser »: it sees them again.
  await m.execute(`return (async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); (await AddonManager.getAddonByID(arguments[0])).quarantineIgnoredByUser = true; })()`, [id]);
  await open(`http://banque.test:${server.port}/sous-ressources?vers=${nested("q2")}`);
  await expect.poll(() => server.paths.includes("/q2/image"), { timeout: 15_000 }).toBe(true);
  await open(`${other}/q2/cookies`);
  await expect.poll(() => server.paths.some((p) => p.startsWith("/note/wr-banque.test_sous-ressources")) && seen("wr-autre.test_q2_image") && server.paths.some((p) => p.startsWith("/note/ck-autre.test_q2_cookies-")), { timeout: 15_000 }).toBe(true);
  expect(server.paths.find((p) => p.startsWith("/note/ck-autre.test_q2_cookies-"))).toMatch(/^\/note\/ck-autre\.test_q2_cookies-[12]-1-1-ok$/);
});

/**
 * webRequest, captureVisibleTab and redirects around a quarantined `mail.banque.test`. The add-on notes to the test server:
 * - `hdr-<path>-<cookie names>` for each request to www.banque.test (a sibling, not quarantined), then rewrites its Cookie
 *   to `propre=change; parent=faux` (the quarantined site's `parent` must stay as it was);
 * - `set-<path>-<Set-Cookie names>` for each response of www.banque.test, then drops every Set-Cookie (the quarantined
 *   site's must still be set); on `/injecte` it adds instead `parent=vole` with two Domain attributes, the last one the
 *   quarantined site's parent domain (Gecko applies the last), lines whose chars above 0xFF reach the network as their
 *   low byte (U+013B is `;`, U+0165 is `e`) in a value, a name and a binaryValue, and a host cookie `injecte`;
 *   on `/echo?octet` its Cookie hides `; parent=faux` behind U+013B;
 * - `cap-<tag>-<ok|denied>`, its screenshot of the selected tab, when it sees a request for `/capture-<tag>`;
 * - `redir-<target host>` on onBeforeRedirect and `30x-<path>` on onHeadersReceived of a redirect.
 */
const sibling = (): Fixture => {
  const id = "sibling@ressac.test";
  const bg = `
    const note = (what) => fetch(${JSON.stringify(server.url)} + "/note/" + what).catch(() => {});
    // Cookie pairs split on ";", Set-Cookie lines on newlines (each line's first pair is its cookie).
    const names = (v, sep) => v.split(sep).map((p) => p.split(";")[0].split("=")[0].trim()).filter(Boolean).sort().join("+");
    const ours = (d) => !d.url.startsWith(${JSON.stringify(server.url)});
    browser.webRequest.onBeforeSendHeaders.addListener((d) => {
      const u = new URL(d.url);
      if (!ours(d) || u.hostname !== "www.banque.test") return;
      note("hdr-" + u.pathname.slice(1) + "-" + names(d.requestHeaders.find((h) => h.name.toLowerCase() === "cookie")?.value ?? "", ";"));
      const cookie = u.search === "?octet" ? "propre=change\u013B parent=faux" : "propre=change; parent=faux";
      return { requestHeaders: [...d.requestHeaders.filter((h) => h.name.toLowerCase() !== "cookie"), { name: "Cookie", value: cookie }] };
    }, { urls: ["<all_urls>"] }, ["blocking", "requestHeaders"]);
    browser.webRequest.onHeadersReceived.addListener((d) => {
      const u = new URL(d.url);
      if (!ours(d)) return;
      if (d.statusCode >= 300 && d.statusCode < 400) note("30x-" + u.hostname + u.pathname.replaceAll("/", "_"));
      if (u.hostname !== "www.banque.test") return;
      if (u.pathname === "/injecte")
        return { responseHeaders: [...d.responseHeaders, { name: "Set-Cookie", value: "parent=vole; Domain=www.banque.test; Domain=.banque.test; Path=/" },
          { name: "Set-Cookie", value: "plante2=1\u013B Domain=.banque.test; Path=/" },
          { name: "Set-Cooki\u0165", value: "plante3=1; Domain=.banque.test; Path=/" },
          { name: "Set-Cookie", binaryValue: [..."plante4=1\u013B Domain=.banque.test; Path=/"].map((c) => c.charCodeAt(0)) },
          { name: "Set-Cookie", value: "injecte=1; Path=/" }] };
      note("set-" + u.pathname.slice(1) + "-" + names(d.responseHeaders.filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value).join("\\n"), "\\n"));
      return { responseHeaders: d.responseHeaders.filter((h) => h.name.toLowerCase() !== "set-cookie") };
    }, { urls: ["<all_urls>"] }, ["blocking", "responseHeaders"]);
    browser.webRequest.onBeforeRedirect.addListener((d) => { if (ours(d)) note("redir-" + new URL(d.redirectUrl).hostname); }, { urls: ["<all_urls>"] });
    browser.webRequest.onBeforeRequest.addListener(async (d) => {
      const tag = new URL(d.url).pathname.split("/capture-")[1];
      if (tag) note("cap-" + tag + "-" + (await browser.tabs.captureVisibleTab().then(() => "ok", () => "denied")));
    }, { urls: ["<all_urls>"] });`;
  return {
    id,
    manifest: { manifest_version: 2, version: "1.0", name: "Voisin", browser_specific_settings: { gecko: { id } }, permissions: ["webRequest", "webRequestBlocking", "<all_urls>"], background: { scripts: ["bg.js"] } },
    files: { "bg.js": bg },
  };
};

/** A proxy add-on: notes `/note/px-<host><path, / as _>-<cookie names>` for each banque.test request it routes (direct). */
const proxied = (): Fixture => {
  const id = "proxied@ressac.test";
  const bg = `
    browser.proxy.onRequest.addListener((d) => {
      const u = new URL(d.url);
      if (u.hostname.endsWith("banque.test")) {
        const cookie = d.requestHeaders.find((h) => h.name.toLowerCase() === "cookie")?.value ?? "";
        const names = cookie.split(";").map((p) => p.split("=")[0].trim()).filter(Boolean).sort().join("+");
        fetch(${JSON.stringify(server.url)} + "/note/px-" + u.hostname + u.pathname.replaceAll("/", "_") + "-" + names).catch(() => {});
      }
      return { type: "direct" };
    }, { urls: ["<all_urls>"] }, ["requestHeaders"]);`;
  return {
    id,
    manifest: { manifest_version: 2, version: "1.0", name: "Mandataire", browser_specific_settings: { gecko: { id } }, permissions: ["proxy", "<all_urls>"], background: { scripts: ["bg.js"] } },
    files: { "bg.js": bg },
  };
};

it("a quarantined site's cookies stay hidden in a sibling's headers; no screenshot of it; no redirect to it is seen", async () => {
  const prefs = { [LIST]: "mail.banque.test", "network.dns.localDomains": "mail.banque.test,www.banque.test,autre.test" };
  w = await launchRessac({ prefs });
  const m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitFor(m, HAS_OURS, (v) => v === true, 15_000);
  // `parent` goes to mail.banque.test (quarantined) and to www.banque.test; `propre` only to www.banque.test.
  const add = (host: string, name: string) =>
    m.execute(`Services.cookies.add(arguments[0], "/", arguments[1], "1", false, false, false, Date.now() + 3600e3, {}, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTP)`, [host, name]);
  await add(".banque.test", "parent");
  await add("www.banque.test", "propre");
  await add("mail.banque.test", "courrier");
  const cookies: string[] = [];
  const site = await startServer({
    routes: {
      "/echo": (req, res) => {
        cookies.push(req.headers.cookie ?? "");
        res.writeHead(200, { "Content-Type": "text/html" }).end("<title>echo</title>");
      },
      "/releve": (_, res) =>
        res.writeHead(200, { "Content-Type": "text/html" }).end(`<script>location.href = URL.createObjectURL(new Blob(["<title>releve</title>"], { type: "text/html" }))</script>`),
      "/injecte": (_, res) => res.writeHead(200, { "Content-Type": "text/html" }).end("<title>injecte</title>"),
      "/pose": (_, res) => res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": ["pose=1; Domain=banque.test; Path=/", "visible=1; Path=/"] }).end("<title>pose</title>"),
    },
  });
  try {
    await installAddon(m, sibling());
    await installAddon(m, proxied());
    const open = async (url: string) => dispatch(m, { type: "openTab", windowId: (await state(m)).windows[0]!.id, url });
    const seen = (what: string) => server.paths.includes(`/note/${what}`);
    const www = `http://www.banque.test:${site.port}`;

    // Headers: the add-on reads only `propre`, and its rewrite keeps the quarantined site's `parent` as it was.
    await open(`${www}/echo`);
    await expect.poll(() => cookies.length, { timeout: 15_000 }).toBe(1);
    await expect.poll(() => server.paths.some((p) => p.startsWith("/note/hdr-echo-")), { timeout: 15_000 }).toBe(true);
    expect(server.paths.filter((p) => p.startsWith("/note/hdr-echo-"))).toEqual(["/note/hdr-echo-propre"]);
    expect(cookies[0]!.split("; ").sort()).toEqual(["parent=1", "propre=change"]);
    // A char above 0xFF never reaches the network as its low byte (U+013B as `;`): ChannelWrapper's ByteString refuses it.
    await open(`${www}/echo?octet`);
    await expect.poll(() => cookies.length, { timeout: 15_000 }).toBe(2);
    expect(cookies[1]!.split("; ").filter((c) => c.startsWith("parent="))).toEqual(["parent=1"]);
    // A proxy add-on is asked before any cookie is added to the request (proxy resolution precedes
    // AddCookiesToRequest): it reads none, on a sibling as on the quarantined site.
    await expect.poll(() => server.paths.some((p) => p.startsWith("/note/px-www.banque.test_echo-")), { timeout: 15_000 }).toBe(true);
    expect(new Set(server.paths.filter((p) => p.startsWith("/note/px-www.banque.test_echo-")))).toEqual(new Set(["/note/px-www.banque.test_echo-"]));
    // Set-Cookie: it sees only `visible`, and dropping them all still sets the quarantined site's `pose`.
    await open(`${www}/pose`);
    await expect.poll(() => server.paths.some((p) => p.startsWith("/note/set-pose-")), { timeout: 15_000 }).toBe(true);
    expect(server.paths.filter((p) => p.startsWith("/note/set-pose-"))).toEqual(["/note/set-pose-visible"]);
    const jar = () => m.execute<string[]>(`return Services.cookies.getCookiesFromHost("www.banque.test", {}).map((c) => c.host + ":" + c.name).sort()`);
    await expect.poll(jar, { timeout: 15_000 }).toContain(".banque.test:pose");
    expect(await jar()).not.toContain("www.banque.test:visible");
    // A Set-Cookie line it adds with two Domain attributes is judged by the last one, the quarantined site's parent
    // domain: dropped, the shared `parent` keeps its value. `injecte`, set from the same response, shows it was applied.
    await open(`${www}/injecte`);
    await expect.poll(jar, { timeout: 15_000 }).toContain("www.banque.test:injecte");
    // Nor do the lines hiding `;` or `e` behind a char above 0xFF plant one there.
    expect(
      await m.execute<string[]>(`return Services.cookies.getCookiesFromHost("banque.test", {}).filter((c) => c.host === ".banque.test").map((c) => c.name + "=" + c.value).sort()`),
    ).toEqual(["parent=1", "pose=1"]);

    // Screenshots: refused on the quarantined tab, taken on another one. The test asks for them with a request from
    // autre.test's origin, outside any tab.
    const capture = async (host: string, url = `http://${host}:${server.port}/cache.html`, shown = url) => {
      await open(url);
      await waitFor(m, `return gBrowser.selectedBrowser.currentURI.spec.startsWith(${JSON.stringify(shown)}) && !gBrowser.selectedBrowser.webProgress.isLoadingDocument`, (v) => v === true, 15_000);
      await m.execute(
        `const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
         const loadingPrincipal = Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(arguments[0]), {});
         NetUtil.asyncFetch({ uri: arguments[0] + "/capture-" + arguments[1], loadingPrincipal, securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL, contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER }, () => {});`,
        [`http://autre.test:${server.port}`, host],
      );
      await expect.poll(() => server.paths.find((p) => p.startsWith(`/note/cap-${host}-`)), { timeout: 15_000 }).toBeTruthy();
      return server.paths.find((p) => p.startsWith(`/note/cap-${host}-`));
    };
    expect(await capture("mail.banque.test")).toBe("/note/cap-mail.banque.test-denied");
    // The proxy still routes the quarantined site (it loaded), without its cookies (`parent`, and its own `courrier`).
    expect(new Set(server.paths.filter((p) => p.startsWith("/note/px-mail.banque.test_cache.html-")))).toEqual(new Set(["/note/px-mail.banque.test_cache.html-"]));
    expect(await capture("autre.test")).toBe("/note/cap-autre.test-ok");
    // A statement the bank opens as a blob: has no host, its origin is the bank's.
    expect(await capture("blob", `http://mail.banque.test:${site.port}/releve`, "blob:")).toBe("/note/cap-blob-denied");

    // Redirects: the hop to the quarantined site is not seen; the hop to autre.test, after it, is.
    await open(`http://autre.test:${server.port}/redirige?vers=${encodeURIComponent(`http://mail.banque.test:${server.port}/cache.html`)}`);
    await waitFor(m, `return gBrowser.selectedBrowser.currentURI.spec.startsWith("http://mail.banque.test:") && !gBrowser.selectedBrowser.webProgress.isLoadingDocument`, (v) => v === true, 15_000);
    await open(`http://autre.test:${server.port}/redirige?vers=${encodeURIComponent(`http://autre.test:${server.port}/cache.html`)}`);
    await expect.poll(() => seen("redir-autre.test"), { timeout: 15_000 }).toBe(true);
    expect(server.paths.filter((p) => p.startsWith("/note/redir-") || p.startsWith("/note/30x-"))).toEqual(["/note/30x-autre.test_redirige", "/note/redir-autre.test"]);
  } finally {
    await site.close();
  }
});
