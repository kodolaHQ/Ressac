import type { ProfileId } from "../../shared/model";
import { accumulateParts, HTML_MAX, readableProfiles, allowedUrl } from "../../core/agent/invisible-read";
import { ProfileDenied, type PageReadOptions, type ReadPage } from "../shims/kernel";
import { containerFor } from "../store/containers";
import type { Store } from "../store/store";
import { guardContainer, localLiteral, watchReading } from "./local-guard";
import { pacedTarget } from "./paced";

const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");

// Read limits: two reads at a time, 30 s each.
const SIMULTANEOUS_READS = 2;
const TOTAL_DELAY_MS = 30_000;
const TOO_SLOW = "Page trop lente : 30 s dépassées";
const FORCED_READ_MARGIN_MS = 4_000;
const QUIET_MS = 2_000;
const MAX_TEXT = 20_000;
const MAX_LINKS = 400;
const MAX_SCROLL_TEXT = 100_000;
const MAX_SCROLL_LINKS = 1_000;
const QUIET_SCROLL_MS = 1_000;
const READING_MS = 250;
const SCROLL_MAX = 20;
const MAX_HOPS = 5;

/** Waits for the turn of a host (the host's `read.changeHost`). */
type WaitHost = (reading: string, host: string, signal?: AbortSignal) => Promise<void>;

/** A paced read stopped at a document of another site: to resume on `target` after that site's turn. */
class Redirection extends Error {
  constructor(readonly target: string) {
    super(`Redirection vers ${hostOf(target)}`);
  }
}

/** A top-level navigation outside the read's addresses, cancelled before it went out: `target` is where it led. */
class NavigationBlocked extends Error {
  constructor(readonly target: string) {
    super("Navigation bloquée : la page mène hors des domaines permis");
  }
}

/** An empty privileged page that hosts the <browser>, as BackgroundPageThumbs does. */
const HOST_PAGE = "chrome://global/content/backgroundPageThumbs.xhtml";
const PUBLIC_IDENTITY = "userContextIdInternal.webaios-reading";

interface Parts {
  title: unknown;
  text: unknown;
  links: unknown;
}
interface Bounds {
  text: number;
  links: number;
}

/** What one read asks the page actor, and how the answer (untrusted: a web process) is shaped. */
interface Reading<T> {
  read(actor: any): Promise<unknown>;
  shape(url: string, raw: unknown): T;
  /** With scrolling: joins the readings taken before each scroll and the final one. */
  cumulate?(readings: unknown[]): unknown;
}

const hostOf = (raw: string) => {
  try {
    return new URL(raw).hostname;
  } catch {
    return "?";
  }
};

// Two reads at a time; a freed place goes straight to the next. An aborted read leaves the queue without a place.
let running = 0;
const queue: (() => void)[] = [];
async function takePlace(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (running < SIMULTANEOUS_READS) {
    running++;
    return;
  }
  await new Promise<void>((ok, ko) => {
    const serve = () => {
      signal?.removeEventListener("abort", leave);
      ok();
    };
    const leave = () => {
      const i = queue.indexOf(serve);
      if (i >= 0) queue.splice(i, 1);
      ko(signal!.reason);
    };
    queue.push(serve);
    signal?.addEventListener("abort", leave, { once: true });
  });
}
function givePlace(): void {
  const next = queue.shift();
  if (next) next();
  else running--;
}

/** Like `p`, but rejected with `signal.reason` as soon as it aborts. */
function untilSignal<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((ok, ko) => {
    const stop = () => ko(signal.reason);
    p.then(ok, ko).finally(() => signal.removeEventListener("abort", stop));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** Private containers of public reads, one per read at a time: two reads never clear each other's cookies. */
const freePublic: number[] = [];
let publicCount = 0;
function takePublic(): number {
  const free = freePublic.pop();
  if (free !== undefined) return free;
  const name = publicCount++ ? `${PUBLIC_IDENTITY}-${publicCount}` : PUBLIC_IDENTITY;
  // Firefox has no API to create a named private identity other than this one; it is kept across restarts.
  const id: number = (ContextualIdentityService.getPrivateIdentity(name) ?? ContextualIdentityService.createForPolicy(name)).userContextId;
  guardContainer(id);
  return id;
}

// Private browsing data is tied to privateBrowsingId: a pattern without it leaves a private read's cookies behind.
const clearContainer = (userContextId: number) =>
  new Promise<void>((ok) =>
    Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId, privateBrowsingId: 1 }, { onDataDeleted: () => ok() }),
  );

/**
 * The host pages being loaded, with their windowless browser: until the load ends nothing else holds them (the web
 * progress holds its listener weakly), and a GC meanwhile (seen under load) stopped the load, the read waiting forever.
 */
const hostPagesLoading = new Set<object>();

/**
 * A windowless browser hosting one remote <browser> in `userContextId` (BackgroundPageThumbs.sys.mjs).
 * `private`: a private window, so that add-ons without private access (webRequest included) never see the page.
 */
async function createBrowser(userContextId: number, o: { private: boolean }): Promise<{ browser: any; close(): void }> {
  const flags =
    Ci.nsIWebBrowserChrome.CHROME_REMOTE_WINDOW |
    Ci.nsIWebBrowserChrome.CHROME_FISSION_WINDOW |
    (o.private ? Ci.nsIWebBrowserChrome.CHROME_PRIVATE_WINDOW : 0);
  const windowless = Services.appShell.createWindowlessBrowser(true, flags);
  const close = () => windowless.close();
  const loading = { windowless, listener: null as object | null };
  hostPagesLoading.add(loading);
  try {
    await new Promise<void>((ok) => {
      const progress = windowless.QueryInterface(Ci.nsIInterfaceRequestor).getInterface(Ci.nsIWebProgress);
      const listener = (loading.listener = {
        QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
        onStateChange(_p: unknown, request: unknown, state: number) {
          if (!request || !(state & Ci.nsIWebProgressListener.STATE_STOP) || !(state & Ci.nsIWebProgressListener.STATE_IS_NETWORK)) return;
          progress.removeProgressListener(listener);
          ok();
        },
      });
      progress.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_ALL);
      windowless.loadURI(Services.io.newURI(HOST_PAGE), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    }).finally(() => hostPagesLoading.delete(loading));
    const doc = windowless.document;
    const browser = doc.createXULElement("browser");
    for (const [k, v] of Object.entries({
      type: "content",
      remote: "true",
      maychangeremoteness: "true",
      disableglobalhistory: "true",
      messagemanagergroup: "ressac-reading",
      manualactiveness: "true",
      usercontextid: String(userContextId),
    }))
      browser.setAttribute(k, v);
    browser.style.width = "1280px";
    browser.style.height = "900px";
    doc.documentElement.appendChild(browser);
    // No sandbox flags on the read's top document: Firefox refuses a COOP page in a sandboxed one (Google, YouTube).
    // Without them, print() and alert() open no window and do not hang the read, popups need a user gesture a read
    // never makes (both checked by e2e); downloads are refused by RessacReadingChild, asked here first.
    for (const until = Date.now() + 5_000; !browser.browsingContext.currentWindowGlobal; await new Promise((r) => setTimeout(r, 10)))
      if (Date.now() > until) throw new Error("Préparation de la page impossible");
    await browser.browsingContext.currentWindowGlobal.getActor("RessacReading").sendQuery("prepare");
    browser.browsingContext.mediaController?.mute();
    // Not throttled as a background tab.
    browser.docShellIsActive = true;
    return { browser, close };
  } catch (e) {
    close();
    throw e;
  }
}

/**
 * Loads `url` in a windowless browser (`profil` null: a private container emptied first; else a login profile's
 * container that no private space uses, or ProfileDenied) and reads it with `reading`. Same guards, same two places,
 * same 30 s for every read. `signal` aborts the read, waiting or running, closes its browser, rejects with its reason.
 */
async function load<T>(
  store: Store,
  url: string,
  o: PageReadOptions & { pacedId?: string; only?: string },
  signal: AbortSignal | undefined,
  reading: Reading<T>,
  screens: number,
  waitHost?: WaitHost,
): Promise<T> {
  const { profile, domains } = o;
  const allowLocal = o.localAddresses === true;
  // `only`: no other top-level document at all, a redirect included, even on an allowed domain.
  const allowed = (u: string) => (o.only === undefined || u === o.only) && allowedUrl(u, domains, true) && (allowLocal || !localLiteral(hostOf(u)));
  const checkProfile = () => {
    if (profile !== null && !readableProfiles(store.state).includes(profile)) throw new ProfileDenied(profile);
  };
  checkProfile();
  // No site name in the message: it may reach the error reports.
  if (!allowed(url)) throw new Error("Adresse refusée pour une lecture");
  const paced = o.pacedId !== undefined && waitHost !== undefined;
  let target = url;
  // Fixed when the first page starts loading: paced redirections and their waits count in the 30 s.
  let deadline = 0;
  // One private container for the whole read: a redirected target sees the redirector's cookies, as in an ordinary redirect.
  let publicId: number | undefined;
  try {
    for (let jumps = 0; ; jumps++) {
      await takePlace(signal);
      let opened: { browser: any; close(): void } | undefined;
      let redirection: string;
      try {
        // The state may have changed while waiting for a place.
        checkProfile();
        signal?.throwIfAborted();
        if (jumps > 0 && Date.now() >= deadline) throw new Error(TOO_SLOW);
        if (profile === null && publicId === undefined) await untilSignal(clearContainer((publicId = takePublic())), signal);
        // Not raced with the signal: the browser must exist to be closed; readIn rejects at once if it aborted meanwhile.
        opened = await createBrowser(publicId ?? containerFor(profile as ProfileId), { private: profile === null });
        deadline ||= Date.now() + TOTAL_DELAY_MS;
        const page = await readIn(opened.browser, target, { allowed, allowLocal, paced }, reading, deadline, signal, screens);
        // The profile went to a private space during the read: what was read does not leave.
        checkProfile();
        return page;
      } catch (e) {
        if (!(e instanceof Redirection)) throw e;
        redirection = e.target;
      } finally {
        opened?.close();
        givePlace();
      }
      // Another site (paced read): its turn is awaited holding no browser nor place, else two reads redirected to the
      // site of a third, itself waiting for a place, would block every read. A loop between sites fails fast.
      if (jumps >= MAX_HOPS) throw new Error("Trop de redirections");
      await untilDeadline((s) => waitHost!(o.pacedId!, new URL(redirection).hostname, s), deadline, signal);
      target = redirection;
    }
  } finally {
    // Emptied after the read too, once its page is gone: no cookie, storage nor service worker waits for the next one.
    if (publicId !== undefined) {
      await clearContainer(publicId);
      freePublic.push(publicId);
    }
  }
}

/** Runs `f`, rejected with the too-slow error at `deadline` and with `signal.reason` if it aborts; `f`'s own signal aborts on either. */
function untilDeadline<T>(f: (s: AbortSignal) => Promise<T>, deadline: number, signal?: AbortSignal): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error(TOO_SLOW)), Math.max(0, deadline - Date.now()));
  const relay = () => stop.abort(signal!.reason);
  signal?.addEventListener("abort", relay, { once: true });
  if (signal?.aborted) relay();
  return untilSignal(f(stop.signal), stop.signal).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", relay);
  });
}

/** The number of screens to scroll: an integer from 0 to 20 (anything else: 0). */
function screensOf(scroll: unknown): number {
  return typeof scroll === "number" && Number.isInteger(scroll) && scroll > 0 ? Math.min(scroll, SCROLL_MAX) : 0;
}

/** The page may have influenced everything but the types and the bounds. */
function shapePage(url: string, p: Parts, b: Bounds): ReadPage {
  const links: ReadPage["links"] = [];
  const seen = new Set<string>();
  for (const l of Array.isArray(p.links) ? (p.links as unknown[]) : []) {
    if (links.length >= b.links) break;
    const raw = (l as { url?: unknown; text?: unknown } | null) ?? {};
    const link = typeof raw.url === "string" ? raw.url : "";
    if (!/^https?:\/\//i.test(link) || seen.has(link)) continue;
    seen.add(link);
    links.push({ text: String(raw.text ?? "").replace(/\s+/g, " ").trim(), url: link });
  }
  return { url, title: String(p.title ?? ""), text: String(p.text ?? "").slice(0, b.text), links };
}

/** Reads a page invisibly, public (`profil: null`) or with a login profile no private space uses. Nothing is kept. */
export function readPage(
  store: Store,
  url: string,
  o: PageReadOptions & { pacedId?: string },
  signal?: AbortSignal,
  waitHost?: WaitHost,
): Promise<ReadPage> {
  const screens = screensOf(o.scroll);
  const bounds = screens > 0 ? { text: MAX_SCROLL_TEXT, links: MAX_SCROLL_LINKS } : { text: MAX_TEXT, links: MAX_LINKS };
  return load(store, url, o, signal, {
    read: (actor) => actor.sendQuery("read", bounds),
    shape: (u, raw) => shapePage(u, (raw ?? { title: "", text: "", links: [] }) as Parts, bounds),
    cumulate: accumulateParts,
  }, screens, waitHost);
}

/** The HTML of a public page (2 MB at most), always in an emptied private container; `url` is the final address. */
export function readHtml(store: Store, url: string, o: { localAddresses?: boolean }, signal?: AbortSignal): Promise<{ url: string; html: string }> {
  return load(store, url, { profile: null, localAddresses: o.localAddresses === true }, signal, {
    read: (actor) => actor.sendQuery("html", { max: HTML_MAX }),
    shape: (u, raw) => ({ url: u, html: typeof raw === "string" ? raw.slice(0, HTML_MAX) : "" }),
  }, 0);
}

/**
 * The source of a document read with a login profile no private space uses (an XML feed): its serialization, 2 MB at
 * most, same guards and limits as readPage. Only `url` itself loads: any other top-level document (a redirect, even on
 * `domains`) is stopped before it goes out, and its address returned with an empty `text`.
 * shortcut: the page actor's `html` query (outerHTML, an XML serialization for an XML document; Firefox's XML viewer
 * lives in a shadow root, outside it), no build:ui; a text/plain document comes back wrapped in HTML, upgrade with an
 * actor query if a text source is read.
 */
export async function readRaw(store: Store, url: string, o: { profile: string; domains: string[] }, signal?: AbortSignal): Promise<{ url: string; text: string }> {
  try {
    return await load(store, url, { profile: o.profile, domains: o.domains, only: url }, signal, {
      read: (actor) => actor.sendQuery("html", { max: HTML_MAX }),
      shape: (u, raw) => ({ url: u, text: typeof raw === "string" ? raw.slice(0, HTML_MAX) : "" }),
    }, 0);
  } catch (e) {
    if (e instanceof NavigationBlocked) return { url: e.target, text: "" };
    throw e;
  }
}

const OUTLOOK_CONVERSATIONS = 40;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

/** The page actor's Outlook snapshot (a web process: untrusted), cut to its known fields, types and sizes. */
function shapeOutlook(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return null;
  const s = raw as Record<string, unknown>;
  const conversations = Array.isArray(s.conversations)
    ? s.conversations.slice(0, OUTLOOK_CONVERSATIONS).map((c) => {
        const r = (typeof c === "object" && c !== null ? c : {}) as Record<string, unknown>;
        const from = (typeof r.from === "object" && r.from !== null ? r.from : {}) as Record<string, unknown>;
        return { id: text(r.id, 500), subject: text(r.subject, 500), from: { name: text(from.name, 300), address: text(from.address, 300) }, date: text(r.date, 100), preview: text(r.preview, 300), unread: r.unread === true };
      })
    : undefined;
  return {
    account: text(s.account, 300),
    inboxUnread: typeof s.inboxUnread === "number" ? s.inboxUnread : undefined,
    focused: s.focused === true,
    othersNew: text(s.othersNew, 20),
    conversations,
  };
}

/**
 * Outlook web read with a login profile no private space uses: the page actor's snapshot of Outlook's own in-page data
 * (null: loaded without it), same guards and limits as readRaw. Only `url` itself loads: a navigation off it (the sign-in
 * page) is stopped before it goes out and its address returned with `snapshot: undefined`. The page closes right after
 * the snapshot: Outlook left open prefetches messages.
 */
export async function readOutlook(store: Store, url: string, o: { profile: string; domains: string[] }, signal?: AbortSignal): Promise<{ url: string; snapshot: unknown }> {
  try {
    return await load(store, url, { profile: o.profile, domains: o.domains, only: url }, signal, {
      read: (actor) => actor.sendQuery("outlook"),
      shape: (u, raw) => ({ url: u, snapshot: shapeOutlook(raw) }),
    }, 0);
  } catch (e) {
    if (e instanceof NavigationBlocked) return { url: e.target, snapshot: undefined };
    throw e;
  }
}

/**
 * Loads `url`, waits for the load then 2 s of calm (until `deadline` at most), scrolls if asked,
 * reads. Every request is guarded (`watchReading`); a top-level navigation outside `allowed` stops the read.
 */
function readIn<T>(
  browser: any,
  url: string,
  g: { allowed: (u: string) => boolean; allowLocal: boolean; paced?: boolean },
  reading: Reading<T>,
  deadline: number,
  signal: AbortSignal | undefined,
  screens: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    let loaded = false;
    let inRead = false;
    let loading = false;
    const forcedAt = deadline - FORCED_READ_MARGIN_MS;
    let calm: ReturnType<typeof setTimeout> | undefined;
    let pause: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    const readings: unknown[] = [];
    const finish = (r: { error: Error } | { page: T }) => {
      if (done) return;
      done = true;
      clearTimeout(calm);
      clearTimeout(forced);
      clearTimeout(limit);
      clearTimeout(pause);
      wake?.();
      unwatch();
      browser.removeProgressListener(listener);
      signal?.removeEventListener("abort", abort);
      if ("error" in r) reject(r.error);
      else resolve(r.page);
    };
    const block = (target: string) => finish({ error: new NavigationBlocked(target) });
    const abort = () => finish({ error: signal!.reason });
    const current = () => browser.currentURI?.spec ?? "";
    const actor = () => browser.browsingContext.currentWindowGlobal.getActor("RessacPage");

    // Ended on finish: the browser stays guarded for local addresses (its unload, a pagehide beacon, comes later).
    // A paced read also stops at a document of another site than the one it started on (resumed after its turn).
    const unwatch = watchReading(browser, {
      allowLocal: g.allowLocal,
      allowTop: (u) => g.allowed(u) && !(g.paced && pacedTarget(url, u)),
      onBlocked: (u) => (g.allowed(u) ? finish({ error: new Redirection(u) }) : block(u)),
    });
    const waitCalm = () => {
      clearTimeout(calm);
      calm = setTimeout(() => void (screens > 0 ? scrollThenRead() : read()), QUIET_MS);
    };
    const listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onStateChange(progress: any, request: any, state: number, status: number) {
        const L = Ci.nsIWebProgressListener;
        if (!progress.isTopLevel || !(state & L.STATE_IS_NETWORK)) return;
        // The <browser>'s initial blank page is not the read.
        if (request instanceof Ci.nsIChannel && request.URI.spec === "about:blank") return;
        if (state & L.STATE_START) {
          loading = true;
          clearTimeout(calm);
        } else if (state & L.STATE_STOP) {
          loading = false;
          // NS_BINDING_ABORTED: a navigation replaced by another (script redirect, meta refresh), not a failure.
          // NS_ERROR_WONT_HANDLE_CONTENT: a download refused (RessacReadingChild), e.g. a link with `download`; the page
          // already shown stays and is read. With nothing shown yet, the read itself was the download: it fails.
          // Not in Cr: compared by name.
          const refused = ChromeUtils.getXPCOMErrorName(status) === "NS_ERROR_WONT_HANDLE_CONTENT" && current() !== "about:blank";
          if (!Components.isSuccessCode(status) && status !== Cr.NS_BINDING_ABORTED && !refused)
            return finish({ error: new Error(`Page non chargée : ${ChromeUtils.getXPCOMErrorName(status)}`) });
          // The shown page stays: its calm, cut by this navigation's start, resumes. A download the page starts while it
          // loads (refused) ends that page's own load: it is the read's first load, else nothing read it until the 30 s.
          if (!Components.isSuccessCode(status) && !refused) return void (loaded && waitCalm());
          const first = !loaded;
          loaded = true;
          // Past the forced-read time already (slow page): read as is.
          if (first && Date.now() >= forcedAt) return void read();
          waitCalm();
        }
      },
    };
    browser.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_ALL);
    browser.addEventListener("oop-browser-crashed", () => finish({ error: new Error("La page s'est arrêtée pendant la lecture") }));

    const read = async () => {
      if (done || inRead) return;
      inRead = true;
      clearTimeout(calm);
      await readNow();
    };
    const readNow = async () => {
      if (done) return;
      try {
        const before = current();
        if (!g.allowed(before)) return block(before);
        const raw = await reading.read(actor());
        // pushState/replaceState may have changed the URL: it must stay allowed.
        const after = current();
        if (!g.allowed(after)) return block(after);
        const all = reading.cumulate && readings.length > 0 ? reading.cumulate([...readings, raw]) : raw;
        finish({ page: reading.shape(after, all) });
      } catch (e) {
        finish({ error: e instanceof Error ? e : new Error(String(e)) });
      }
    };
    const sleep = (ms: number) =>
      new Promise<void>((ok) => {
        wake = ok;
        pause = setTimeout(ok, ms);
      });
    const measure = async (name: string): Promise<{ height: number; bottom: boolean }> => {
      const raw = (await actor().sendQuery(name)) as { height?: unknown; bottom?: unknown } | null;
      return { height: typeof raw?.height === "number" ? raw.height : 0, bottom: raw?.bottom === true };
    };
    /** One screen at a time until `screens`, the bottom of a page that stopped growing, or the forced read. */
    const scrollThenRead = async () => {
      if (done || inRead) return;
      inRead = true;
      clearTimeout(calm);
      try {
        for (let n = 0; n < screens && Date.now() < forcedAt; n++) {
          const here = current();
          if (!g.allowed(here)) return block(here);
          // What the page shows before scrolling: a virtualized list removes it afterwards.
          if (reading.cumulate) {
            readings.push(await reading.read(actor()));
            if (done) return;
          }
          const { height: before } = await measure("scroll");
          let m = { height: before, bottom: false };
          let height = -1;
          let since = Date.now();
          for (;;) {
            if (done) return;
            m = await measure("measure");
            if (done) return;
            const now = Date.now();
            if (m.height !== height || loading) {
              height = m.height;
              since = now;
            }
            if (now >= forcedAt || now - since >= QUIET_SCROLL_MS) break;
            await sleep(Math.min(READING_MS, forcedAt - now));
          }
          if (m.bottom && m.height <= before) break;
        }
      } catch {
        // A scroll failed (the page navigates): no more scrolling, read at the next calm or the forced read.
        if (done) return;
        screens = 0;
        inRead = false;
        if (loaded && !loading) waitCalm();
        return;
      }
      await readNow();
    };
    const forced = setTimeout(() => {
      if (loaded) void read();
    }, Math.max(0, forcedAt - Date.now()));
    const limit = setTimeout(() => finish({ error: new Error(TOO_SLOW) }), Math.max(0, deadline - Date.now()));
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    // shortcut: a top-level navigation to a custom scheme (mailto:, an app's own) may show the external app dialog,
    // nothing blocks it in the reading browser; upgrade with a content-dispatch guard if reads hit such pages.
    try {
      const uri = Services.io.newURI(url);
      browser.loadURI(uri, {
        triggeringPrincipal: Services.scriptSecurityManager.createContentPrincipal(uri, { userContextId: Number(browser.getAttribute("usercontextid")) }),
        loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_BYPASS_HISTORY,
      });
    } catch (e) {
      finish({ error: e instanceof Error ? e : new Error(String(e)) });
    }
  });
}
