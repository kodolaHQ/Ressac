// Page actor: the parent asks, the child reads the page (Xray view: the page cannot fake what is read).
// Kept small: the build copies this file, so any change here needs a rebuild of the app (build:ui).
export class RessacPageParent extends JSWindowActorParent {}

/** The largest page text the agent reads. */
const TEXT_MAX = 100_000;
/** The body kept for the agent's memory. */
const MEMORY_TEXT_MAX = 20_000;
const LINKS_MAX = 500;
/** A menu zone's share of LINKS_MAX: a page's 600 menu links never crowd out its content's, which has no quota. */
const LINKS_PER_ZONE = 150;
const QUOTA_ZONES = new Set<Zone>(["nav", "header", "footer", "aside", "lang"]);
const PDF_PAGES_MAX = 60;
const PDF_READ_MS = 5_000;
const BLOCKS_MAX = 6_000;
const BLOCKS_TEXT_MAX = 200_000;
const READER_MS = 3_000;
/** Past this many elements the reader mode would take the whole page's time: the blocks do without it. */
const READER_ELEMENTS_MAX = 20_000;
/** One block's text: a single huge text node never fills the whole budget. */
const BLOCK_TEXT_MAX = 5_000;
/** A JSON-LD script past this size is not parsed (the kernel keeps 20 pairs anyway). */
const JSON_LD_MAX = 50_000;

type Zone = "main" | "other" | "aside" | "header" | "nav" | "footer" | "lang";
const ZONE_TAG: Record<string, Zone> = { NAV: "nav", HEADER: "header", FOOTER: "footer", ASIDE: "aside", MAIN: "main", ARTICLE: "main" };
const ZONE_ROLE: Record<string, Zone> = { navigation: "nav", banner: "header", contentinfo: "footer", complementary: "aside", main: "main", article: "main", search: "nav" };
const ZONE_HINT: [RegExp, Zone][] = [
  [/(^|[-_ ])(interlanguage|lang(uage)?s?[-_ ]?(list|switch|select|menu)|p-lang)/i, "lang"],
  [/(^|[-_ ])(nav|navbar|menu|breadcrumb|toc|sidebar|vector-menu|mw-panel|navigation|editsection)($|[-_ ])/i, "nav"],
  [/(^|[-_ ])(footer|foot|colophon)($|[-_ ])/i, "footer"],
  [/(^|[-_ ])(cookie|consent|banner|advert|ads?)($|[-_ ])/i, "aside"],
];
const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "TITLE", "SELECT", "TEXTAREA", "svg"]);

const zoneOwn = (el: Element): Zone | undefined => {
  // The page-wide classes of body and html (« has-main-navigation ») say nothing of where a link sits.
  if (el.tagName === "BODY" || el.tagName === "HTML") return undefined;
  const z = ZONE_TAG[el.tagName] ?? ZONE_ROLE[el.getAttribute("role") ?? ""];
  if (z) return z;
  const hint = `${el.id} ${typeof el.className === "string" ? el.className : ""}`.trim();
  if (hint) for (const [re, zone] of ZONE_HINT) if (re.test(hint)) return zone;
  return undefined;
};

// <visibility-rule> The agent read's rule for text a person cannot see, the same lines in core/hide/text-map.ts and
// chrome/agent/page-actor.ts (a module shared by two actor entries would become a chunk the jar does not ship);
// test/hide/visibility-rule.test.ts keeps the two copies equal.
/**
 * `unseen`: text transparent (but not gradient text, drawn by its background) or the colour of its background.
 * `stealthy`: rendered, yet faded, tiny, clipped, collapsed or off screen.
 */
function visibilityRule(doc: Document) {
  const view = doc.defaultView!;
  // A dark colour scheme may paint the canvas dark: the page's background is then unknown ("").
  // The meta tag does not show in the computed `color-scheme`.
  const scheme = `${view.getComputedStyle(doc.documentElement).colorScheme} ${doc.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? ""}`;
  const canvas = /dark/.test(scheme) ? "" : "rgb(255, 255, 255)";
  const backgrounds = new WeakMap<Element, string>();
  /** The colour behind an element's text, "" when unknown (an image or gradient is behind it). */
  const background = (el: Element | null): string => {
    if (!el) return canvas;
    const known = backgrounds.get(el);
    if (known !== undefined) return known;
    const cs = el.ownerDocument.defaultView!.getComputedStyle(el);
    const c = cs.backgroundColor;
    const r = cs.backgroundImage && cs.backgroundImage !== "none" ? "" : !c || alpha(c) < 0.1 ? background(el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null)) : c;
    backgrounds.set(el, r);
    return r;
  };
  const numbers = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
  const rgb = (c: string) => numbers(c).slice(0, 3);
  const alpha = (c: string) => (c === "transparent" ? 0 : (numbers(c)[3] ?? 1));
  /** Text a person cannot see: transparent (but not gradient text, drawn by its background) or its background's colour. */
  const unseen = (el: Element, cs: CSSStyleDeclaration) =>
    (alpha(cs.color) < 0.1 && cs.backgroundClip !== "text") || sameColour(cs.color, background(el));
  const sameColour = (a: string, b: string) => {
    const [x, y] = [rgb(a), rgb(b)];
    return x.length === 3 && y.length === 3 && Math.abs(x[0]! - y[0]!) + Math.abs(x[1]! - y[1]!) + Math.abs(x[2]! - y[2]!) < 24;
  };
  /** Rendered, yet a person cannot see it. */
  const stealthy = (el: Element, cs: CSSStyleDeclaration) => {
    if (Number(cs.opacity) < 0.05 || parseFloat(cs.fontSize) < 4) return true;
    if (/rect\(0|inset\(50%|inset\(100%/.test(cs.clip + cs.clipPath)) return true;
    if (cs.display.startsWith("inline") || cs.display === "contents") return false;
    const r = el.getBoundingClientRect();
    return ((r.width <= 1 || r.height <= 1) && cs.overflow !== "visible") || r.right < -50 || r.bottom + view.scrollY < -50 || r.left < -2000;
  };
  return { unseen, stealthy };
}
// </visibility-rule>

/**
 * The page as displayed, like innerText but through open and closed shadow roots, slots and frames of the page's own
 * origin (another origin's frame is never read: the user's grant is for this one). Its http(s) links, tagged with their
 * zone, at most LINKS_MAX and LINKS_PER_ZONE per menu zone (one per address, fragment dropped, and zone). The text stops at
 * `max`; the walk goes on for the links. Its blocks: the visible text by block, with heading weight and zone, without
 * the text a person cannot see (tiny, transparent, off screen, clipped, the colour of its background), the usual
 * carrier of instructions hidden from the reader. Blocks only with `capture`: the search reads, not every page read.
 * A link a person cannot see is never listed.
 */
function readDisplayed(doc: Document, max: number, capture: boolean) {
  const origin = (doc as any).nodePrincipal.origin;
  const parts: string[] = [];
  let length = 0;
  let newline = true;
  const links: { text: string; url: string; zone: Zone; image?: string }[] = [];
  const seen = new Map<string, (typeof links)[number]>();
  const perZone = new Map<Zone, number>();
  /** Shadow roots or frames were walked: content the reader mode never sees. */
  let deep = false;
  const blocks: { text: string; h: number; zone: Zone; row?: number }[] = [];
  let blocksText = 0;
  let cur: { text: string; h: number; zone: Zone; row?: number; pre?: boolean } | null = null;
  const flush = () => {
    if (cur && blocks.length < BLOCKS_MAX && blocksText < BLOCKS_TEXT_MAX) {
      // Code keeps its lines and indentation in the reduced page too.
      cur.text = cur.pre ? cur.text.replace(/^\n+|\s+$/g, "") : cur.text.replace(/\s+/g, " ").trim();
      delete cur.pre;
      if (cur.text) {
        blocks.push(cur);
        blocksText += cur.text.length;
      }
    }
    cur = null;
  };
  const view = doc.defaultView!;
  const bodySize = parseFloat(view.getComputedStyle(doc.body ?? doc.documentElement).fontSize) || 16;
  const { unseen, stealthy } = visibilityRule(doc);
  /** A link's photo: its first https image a person can see (a pixel or a data: placeholder is passed over). Links without an image cost no layout. */
  const photo = (a: Element, cs: CSSStyleDeclaration): string | undefined => {
    // shortcut: images in a shadow root inside the link are missed, upgrade if a real site needs it.
    const inside = imageIn(a.querySelectorAll("img"));
    if (inside || (cs.position !== "absolute" && cs.position !== "fixed")) return inside;
    // A link laid over its card (Leboncoin): the photo is under it, beside it in the box it covers.
    const over = a.getBoundingClientRect();
    const box = (a as HTMLElement).offsetParent ?? a.parentElement;
    return box ? imageIn(box.querySelectorAll("img"), over) : undefined;
  };
  /** The first https image a person can see, whose centre is within `under` when given. */
  const imageIn = (imgs: Iterable<HTMLImageElement>, under?: DOMRect): string | undefined => {
    for (const img of imgs) {
      const cs = img.ownerDocument.defaultView!.getComputedStyle(img);
      const r = img.getBoundingClientRect();
      if (!(img as any).checkVisibility({ opacityProperty: true, visibilityProperty: true }) || stealthy(img, cs) || r.width <= 1 || r.height <= 1) continue;
      if (under) {
        const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
        if (x < under.left || x > under.right || y < under.top || y > under.bottom) continue;
      }
      const src = img.currentSrc || img.src;
      if (/^https:/i.test(src)) return src;
    }
    return undefined;
  };
  /** A link's name: its text, else the longest of its labels (an overlay link often has only « Voir l'annonce » and a title). */
  const nameOf = (a: Element): string => {
    const text = (a.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text) return text;
    const labels = [a.getAttribute("aria-label"), a.getAttribute("title"), a.querySelector("[title]")?.getAttribute("title"), a.querySelector("img[alt]")?.getAttribute("alt")];
    return labels.reduce<string>((best, l) => ((l ?? "").trim().length > best.length ? (l ?? "").replace(/\s+/g, " ").trim() : best), "");
  };
  const headingOf = (el: Element, cs: CSSStyleDeclaration, text: string) => {
    for (let e: Element | null = el, i = 0; e && i < 4; e = e.parentElement, i++) {
      const m = /^H([1-6])$/.exec(e.tagName);
      if (m) return Number(m[1]);
      if (e.getAttribute("role") === "heading") return Math.min(6, Math.max(1, Number(e.getAttribute("aria-level")) || 2));
    }
    const size = parseFloat(cs.fontSize) || 0;
    // Visual weight: big or bold short text is a heading even without the tag.
    return text.length < 120 && (size >= bodySize * 1.35 || (Number(cs.fontWeight) >= 600 && size >= bodySize * 1.1)) ? 3 : 0;
  };
  const add = (t: string) => {
    if (length >= max) return;
    parts.push(t);
    length += t.length;
    newline = t.endsWith("\n");
  };
  const breakLine = () => {
    if (!newline) add("\n");
  };
  const walk = (node: Node, zone: Zone, visible: boolean, pre: boolean, stealth: boolean): void => {
    if (length >= max && links.length >= LINKS_MAX && (!capture || blocks.length >= BLOCKS_MAX || blocksText >= BLOCKS_TEXT_MAX)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!visible) return;
      const raw = node.nodeValue ?? "";
      if (!raw.trim()) {
        // Whitespace between inline pieces separates words; in code it is the line breaks and the indentation.
        if (length < max && (pre || !(newline || /\s$/.test(parts.at(-1) ?? "")))) add(pre ? raw : " ");
        if (cur && !stealth && cur.text.length < BLOCK_TEXT_MAX) cur.text += pre ? raw : " ";
        return;
      }
      if (length < max) {
        // Preformatted text (code) keeps its line breaks and indentation, as innerText does.
        const t = pre ? raw : raw.replace(/\s+/g, " ");
        add(newline && !pre ? t.trimStart() : t);
      }
      if (!capture || stealth) return;
      const parent = node.parentElement;
      const cs = parent && parent.ownerDocument.defaultView!.getComputedStyle(parent);
      if (!parent || !cs || unseen(parent, cs)) return;
      if (!cur) {
        const cell = parent.closest("td, th");
        const tr = cell?.parentElement;
        cur = { text: "", h: headingOf(parent, cs, raw.trim()), zone, ...(pre ? { pre } : {}), ...(tr ? { row: [...tr.parentElement!.children].indexOf(tr) } : {}) };
      }
      if (cur.text.length < BLOCK_TEXT_MAX) cur.text += raw.slice(0, BLOCK_TEXT_MAX - cur.text.length);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) for (const c of node.childNodes) walk(c, zone, visible, pre, stealth);
      return;
    }
    const el = node as Element;
    if (SKIP.has(el.tagName)) return;
    const cs = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (!cs || cs.display === "none") return;
    const z = zoneOwn(el) ?? zone;
    const shown = cs.visibility === "visible";
    const keep = cs.whiteSpace.startsWith("pre") || cs.whiteSpace === "break-spaces";
    const block = !cs.display.startsWith("inline") && cs.display !== "contents";
    const hidden = stealth || stealthy(el, cs);
    if (el.tagName === "BR") return add("\n");
    if (block) {
      breakLine();
      flush();
    }
    if (el.tagName === "A" && shown && !hidden && !unseen(el, cs)) {
      const url = (el as HTMLAnchorElement).href;
      const key = `${z} ${String(url).split("#")[0]}`;
      const had = seen.get(key);
      if (had) {
        // A card often links twice, title then photo: the photo, or the name, may come with another copy.
        if (!had.text) had.text = nameOf(el).slice(0, 200);
        if (!had.image) {
          const image = photo(el, cs);
          if (image) had.image = image;
        }
      } else if (typeof url === "string" && /^https?:/i.test(url) && links.length < LINKS_MAX && !(QUOTA_ZONES.has(z) && (perZone.get(z) ?? 0) >= LINKS_PER_ZONE)) {
        perZone.set(z, (perZone.get(z) ?? 0) + 1);
        const image = photo(el, cs);
        const link = { text: nameOf(el).slice(0, 200), url, zone: z, ...(image ? { image } : {}) };
        seen.set(key, link);
        links.push(link);
      }
    }
    // A UA widget's root (a text input's value, video controls) is the browser's, not the page's: innerText skips it too.
    const own = (el as any).openOrClosedShadowRoot as (ShadowRoot & { isUAWidget(): boolean }) | null;
    const shadow = own && !own.isUAWidget() ? own : null;
    if (shadow) {
      deep = true;
      walk(shadow, z, shown, keep, hidden);
    }
    else if (el.tagName === "SLOT") {
      const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
      for (const c of assigned.length ? assigned : el.childNodes) walk(c, z, shown, keep, hidden);
    } else if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      let inner: Document | null = null;
      try {
        inner = (el as HTMLIFrameElement).contentDocument;
      } catch {}
      if (inner?.body && (inner as any).nodePrincipal.origin === origin) {
        deep = true;
        walk(inner.body, z, shown, keep, hidden);
      }
    } else for (const c of el.childNodes) walk(c, z, shown, keep, hidden);
    if (block) {
      breakLine();
      flush();
    }
  };
  const root = doc.body ?? doc.documentElement;
  if (root) walk(root, "other", true, false, false);
  flush();
  return { text: parts.join("").trim().slice(0, max), links, blocks, deep };
}

/** The structured data the page publishes for engines: its JSON-LD, then its meta tags and microdata as objects. */
function structuredData(doc: Document): unknown[] {
  const out: unknown[] = [];
  for (const s of [...doc.querySelectorAll('script[type="application/ld+json"]')].slice(0, 20)) {
    const raw = s.textContent ?? "";
    if (raw.length > JSON_LD_MAX) continue;
    try {
      out.push(JSON.parse(raw));
    } catch {}
  }
  const meta: Record<string, string> = {};
  for (const m of [...doc.querySelectorAll("meta[property], meta[name]")].slice(0, 200)) {
    const k = m.getAttribute("property") || m.getAttribute("name") || "";
    const v = m.getAttribute("content") ?? "";
    if (/^(og:|article:|product:|description$|author$|date$)/i.test(k) && v) meta[k] = v.slice(0, 500);
  }
  if (Object.keys(meta).length) out.push(meta);
  const micro: Record<string, string> = {};
  for (const e of [...doc.querySelectorAll("[itemprop]")].slice(0, 80)) {
    // Attributes only: an element's text may be hidden from the person, the blocks carry what is shown.
    const v = (e.getAttribute("content") || e.getAttribute("datetime") || "").replace(/\s+/g, " ").trim();
    const k = e.getAttribute("itemprop") ?? "";
    if (k && v && v.length < 300) micro[k] ??= v;
  }
  if (Object.keys(micro).length) out.push(micro);
  return out;
}

/** The reader mode's text of the main content, or undefined (none found, or not within READER_MS). */
async function readerText(doc: Document, win: Window): Promise<string | undefined> {
  const { ReaderMode } = ChromeUtils.importESModule("moz-src:///toolkit/components/reader/ReaderMode.sys.mjs") as any;
  const late = new Promise<null>((ok) => win.setTimeout(() => ok(null), READER_MS));
  const article = await Promise.race([ReaderMode.parseDocument(doc), late]);
  return article?.textContent ? String(article.textContent).slice(0, BLOCKS_TEXT_MAX) : undefined;
}

/** What the document's channel says: response status and the addresses it was redirected from. */
function channelFacts(docShell: any): { status?: number; redirects?: string[] } {
  const out: { status?: number; redirects?: string[] } = {};
  try {
    const ch = docShell.currentDocumentChannel;
    try {
      out.status = ch.QueryInterface(Ci.nsIHttpChannel).responseStatus;
    } catch {}
    try {
      out.redirects = ch.loadInfo.redirectChain.map((e: any) => String(e.principal?.spec ?? "")).filter(Boolean);
    } catch {}
  } catch {}
  return out;
}

/**
 * The text of the PDF the built-in viewer shows, page by page; null for any other document. Only a PDF document is asked
 * (a web page could define a fake viewer to replace the text read), and never beyond PDF_READ_MS.
 */
async function pdfText(doc: Document, win: Window, max: number): Promise<string | null> {
  if (doc.contentType !== "application/pdf") return null;
  const pdf = (win as any).wrappedJSObject?.PDFViewerApplication?.pdfDocument;
  if (!pdf) return null;
  const pages: string[] = [];
  let length = 0;
  for (let i = 1; i <= Math.min(Number(pdf.numPages) || 0, PDF_PAGES_MAX) && length < max; i++) {
    const page = Cu.waiveXrays(await pdf.getPage(i));
    const content = Cu.waiveXrays(await page.getTextContent());
    const items = Array.prototype.slice.call(content.items, 0, max) as any[];
    const text = items.map((it) => String(it.str ?? "") + (it.hasEOL ? "\n" : "")).join("").slice(0, max - length);
    pages.push(text);
    length += text.length;
  }
  return pages.join("\n\n").slice(0, max);
}

/** Outlook: how long the page's own data may take to show up, and how often it is looked at meanwhile. */
const OUTLOOK_WAIT_MS = 10_000;
const OUTLOOK_POLL_MS = 100;

/**
 * Runs in a sandbox with the page's principal (never privileged), stringified: no outside name. Outlook web's own
 * in-page store, reduced to the snapshot's fields (parseOutlook), as a JSON string; "null" while the inbox folder is
 * not there. `ready`: the shown view's rows are there too (none only for an empty inbox). The focused-inbox rollup store's `uniqueSenders` is never read.
 */
function outlookSnapshot(maxConversations: number, maxPreview: number): string {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const root = (window as any).__satchelGlobalContext?.rootStore;
  if (!root || typeof root.get !== "function") return "null";
  const folders = root.get("folderStore")?.folderTable;
  let inbox: any;
  if (folders && typeof folders.values === "function") for (const f of folders.values()) if (f?.distinguishedFolderType === "inbox") { inbox = f; break; }
  if (!inbox) return "null";
  const config = root.get("owaSessionStore")?.userConfiguration;
  const listview = root.get("listview");
  const selected = listview?.listViewStateByModule?.get?.("Mail")?.selectedTableViewId;
  const view = selected === undefined ? undefined : listview?.tableViews?.get?.(selected);
  // The owner's mailbox's rollup store: the only one, else the one named after the owner's address or mailbox guid.
  const settings = config?.SessionSettings;
  const rollups: string[] = [];
  if (typeof root.keys === "function") for (const k of root.keys()) if (typeof k === "string" && k.endsWith("_focusedInboxRollupStore")) rollups.push(k);
  const owner = [settings?.UserEmailAddress, settings?.MailboxGuid].filter((v) => typeof v === "string" && v).map((v) => `${v.toLowerCase()}_focusedinboxrollupstore`);
  const rollupKey = rollups.length === 1 ? rollups[0] : rollups.find((k) => owner.includes(k.toLowerCase()));
  // Undefined when « Autres » has nothing new (measured).
  const othersNew = rollupKey === undefined ? undefined : root.get(rollupKey)?.unseenCountToDisplay;
  let conversations: unknown[] | undefined;
  const rowKeys = view?.rowKeys;
  if (rowKeys && typeof rowKeys.length === "number") {
    const relations = listview.tableViewConversationRelations;
    const items = listview.conversationItems;
    // A row's relation is keyed by the selected view's id then the row key (measured 25/25): no other view's answers.
    const relationOf = (rowKey: unknown) => relations?.get?.(String(selected) + rowKey);
    conversations = [];
    for (let i = 0; i < rowKeys.length && conversations.length < maxConversations; i++) {
      const r = relationOf(rowKeys[i]);
      if (!r) continue;
      const id = str(r.id);
      const sender = r.lastSender?.Mailbox;
      conversations.push({
        id,
        subject: str(id === undefined ? undefined : items?.get?.(id)?.subject),
        from: { name: str(sender?.Name), address: str(sender?.EmailAddress) },
        date: str(r.lastDeliveryTimeStamp),
        preview: str(r.previewText)?.slice(0, maxPreview),
        unread: typeof r.unreadCount === "number" && r.unreadCount > 0,
      });
    }
  }
  return JSON.stringify({
    // An empty view is final only for an empty inbox: else its rows are still on their way, and rows are final once one maps.
    ready: conversations !== undefined && (rowKeys.length > 0 ? conversations.length > 0 : inbox.UnreadCount === 0),
    snapshot: {
      account: str(config?.SessionSettings?.UserEmailAddress),
      inboxUnread: typeof inbox.UnreadCount === "number" ? inbox.UnreadCount : undefined,
      rowCount: conversations === undefined ? undefined : rowKeys.length,
      focused: view?.tableQuery?.focusedViewFilter === 0 && config?.UserOptions?.IsFocusedInboxEnabled === true,
      othersNew: typeof othersNew === "number" ? String(othersNew) : str(othersNew),
      conversations,
    },
  });
}

/**
 * Outlook's snapshot once the inbox and the shown view's rows are there (`waitMs`, OUTLOOK_WAIT_MS at most: then what is there, null
 * without the inbox). Read in a throwaway sandbox with the page's principal: page code it calls runs unprivileged, and
 * only a string comes out, parsed here into plain values.
 */
async function readOutlook(win: Window, doc: Document, waitMs: number): Promise<unknown> {
  const world = Cu.Sandbox((doc as any).nodePrincipal, { sandboxPrototype: win, wantXrays: false, wantComponents: false, sameZoneAs: win, sandboxName: "Ressac · outlook" });
  const code = `(${outlookSnapshot.toString()})(40, 300)`;
  let last: unknown = null;
  try {
    for (const until = Date.now() + waitMs; ; ) {
      let raw: unknown;
      try {
        raw = Cu.evalInSandbox(code, world, "latest", "ressac-outlook.js", 1);
      } catch {}
      const r = typeof raw === "string" ? (JSON.parse(raw) as { ready?: unknown; snapshot?: unknown } | null) : null;
      if (r) last = r.snapshot ?? null;
      if (r?.ready === true || Date.now() >= until) return last;
      // Xray: the page's own timers cannot be swapped in.
      await new Promise((ok) => win.setTimeout(ok, OUTLOOK_POLL_MS));
    }
  } finally {
    Cu.nukeSandbox(world);
  }
}

export class RessacPageChild extends JSWindowActorChild {
  receiveMessage(m: { name: string; data?: any }) {
    const doc = this.document;
    // The page's http(s) links, deduplicated, at most `max`.
    const collect = (max: number) => {
      const seen = new Set<string>();
      const links: { text: string; url: string }[] = [];
      for (const a of doc.querySelectorAll("a[href]") as NodeListOf<HTMLAnchorElement>) {
        if (links.length >= max) break;
        const url = a.href;
        if (typeof url !== "string" || !/^https?:/i.test(url) || seen.has(url)) continue;
        seen.add(url);
        links.push({ text: (a.innerText || a.textContent || "").replace(/\s+/g, " ").trim(), url });
      }
      return links;
    };
    const win = this.contentWindow;
    const el = doc.scrollingElement || doc.documentElement;
    switch (m.name) {
      case "getText":
        return (async () => {
          let shown: { text: string; links: { text: string; url: string; zone?: string; image?: string }[]; blocks?: unknown[]; deep?: boolean };
          const capture = m.data?.capture === true;
          try {
            shown = readDisplayed(doc, TEXT_MAX, capture);
          } catch {
            // A page the walk cannot go through (nested far too deep): what innerText gives. No blocks: innerText
            // keeps the text a person cannot see, which the blocks exist to leave out.
            shown = { text: (doc.body?.innerText ?? "").slice(0, TEXT_MAX), links: collect(LINKS_MAX), ...(capture ? { blocks: [] } : {}) };
          }
          // The viewer's own text is only its rendered pages: the PDF itself has them all. Xray: the page's own timers cannot be swapped in.
          const late = new Promise<null>((ok) => win.setTimeout(() => ok(null), PDF_READ_MS));
          const pdf = await Promise.race([pdfText(doc, win, TEXT_MAX), late]).catch(() => null);
          const read = { text: pdf ?? shown.text, selection: String(win.getSelection() ?? ""), links: shown.links };
          if (!capture) return read;
          // The reader mode works on a copy without shadow roots nor frames: on such a page it would drop their text.
          const reader =
            pdf === null && !shown.deep && doc.getElementsByTagName("*").length <= READER_ELEMENTS_MAX ? await readerText(doc, win).catch(() => undefined) : undefined;
          const passwords = [...doc.querySelectorAll('input[type="password"]')].filter((i) => (i as any).checkVisibility?.({ opacityProperty: true, visibilityProperty: true })).length;
          return {
            ...read,
            ...(pdf === null && shown.blocks ? { blocks: shown.blocks } : {}),
            structured: structuredData(doc),
            ...(reader ? { reader } : {}),
            ...channelFacts(this.docShell),
            contentType: doc.contentType,
            passwords,
          };
        })();
      // The parts of the page retained for the agent's memory.
      case "getParts": {
        const text = (sel: string) => (doc.querySelector(sel) as HTMLElement | null)?.innerText ?? "";
        const description = (doc.querySelector('meta[name="description"]') as HTMLMetaElement | null)?.content ?? "";
        if (m.data?.video)
          return {
            body: "",
            video: {
              title: text("h1.ytd-watch-metadata") || doc.title,
              channel: text("ytd-watch-metadata #channel-name a") || text("#owner #channel-name a"),
              description: text("#description") || description,
            },
          };
        return { description, body: (doc.body?.innerText ?? "").slice(0, MEMORY_TEXT_MAX) };
      }
      // Invisible reading. The parent bounds and checks what comes back.
      case "read": {
        return { title: doc.title, text: (doc.body?.innerText ?? "").slice(0, m.data.text), links: collect(m.data.links) };
      }
      // The page's height, then one screen down: never a click, a key or focus; the page sees an ordinary scroll.
      case "scroll": {
        const height = el ? el.scrollHeight : 0;
        (el ?? win).scrollBy(0, win.innerHeight || 900);
        return { height: height };
      }
      case "measure":
        if (!el) return { height: 0, bottom: true };
        return { height: el.scrollHeight, bottom: el.scrollTop + (win.innerHeight || el.clientHeight) >= el.scrollHeight - 2 };
      case "html":
        return (doc.documentElement?.outerHTML ?? "").slice(0, m.data.max);
      case "outlook":
        return readOutlook(win, doc, Math.min(OUTLOOK_WAIT_MS, Math.max(0, Number(m.data?.waitMs) || 0)));
    }
    return undefined;
  }
}

/**
 * Invisible reads only (messagemanagergroup ressac-reading), in every frame: what a page cannot display is refused
 * (DONT_RETARGET), never downloaded nor handed to an app. Set on each new document, the parent also asks it once
 * before the read loads: a browsing context replaced by a navigation starts without it.
 */
export class RessacReadingParent extends JSWindowActorParent {}
export class RessacReadingChild extends JSWindowActorChild {
  handleEvent() {
    this.docShell.allowContentRetargeting = false;
  }
  receiveMessage() {
    this.docShell.allowContentRetargeting = false;
    return true;
  }
}
