import { format } from "../../shared/i18n";
import { NETWORK_HINTS_PATTERN, containsNetworkHint } from "../../shared/network-hints";
import { ensureFramesSubstitution, framesKindDir, framesOrigin } from "./frames-root";
import { KIT_VERSION, kitFonts, kitStyle } from "./widget-kit";

/**
 * The widgets' CSP: a resource:// file cannot carry a response header, so the CSP is
 * injected as a `<meta http-equiv>` into the copy the sidebar writes.
 */
export const CSP_WIDGET =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; frame-src 'none'; require-trusted-types-for 'script'; trusted-types default";
/** Served in place of a display that contains a network hint, in the language Firefox shows (chrome/store sets it). */
export const displayDenied = (): string =>
  `<!doctype html><meta charset="utf-8"><p style="font: 13px system-ui; color-scheme: light dark; color: light-dark(#c9473e, #e5736b)">${format((typeof Services === "undefined" ? undefined : Services.locale?.requestedLocales[0]) ?? "en", "chrome-display-denied")}</p>`;

const ID_WIDGET = /^[a-z0-9-]+$/;

/** The frame's URL: the sanitized copy, dated with the source's mtime (a new mtime reloads the frame). */
export function displayUrl(id: string, mtime: number | string): string {
  return `${framesOrigin()}/widgets/${id}/display-${mtime}.html`;
}

/** The folder of a widget's copies: `<framesDir>/widgets/<id>/`. */
function copiesFolder(id: string): string {
  return PathUtils.join(framesKindDir("widgets"), id);
}

/**
 * The copies folder, created then confined to `<framesDir>/widgets`: a copies folder that is a symbolic
 * link is refused. Returns its real path, where the copies are written.
 */
async function confinedCopiesFolder(id: string): Promise<string | null> {
  const folder = copiesFolder(id);
  await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
  const root = realPath(framesKindDir("widgets"));
  const real = realPath(folder);
  return root && real && real.startsWith(root + "/") ? real : null;
}

/** The copy's key: the source's mtime and size (a rewrite that keeps the mtime still changes it), and the kit's version. */
export function copyKey(mtime: number, size: number): string {
  return `${Math.round(mtime)}-${size}-k${KIT_VERSION}`;
}

/** The sanitized copy of a display: `<copiesFolder>/display-<mtime>.html`. */
export function copyPath(id: string, mtime: number | string): string {
  return PathUtils.join(copiesFolder(id), `display-${mtime}.html`);
}

/**
 * `realpath`, synchronous (`nsIFile.normalize`). The agent writes in the widgets' folders: a symbolic link must not
 * show a Mac file there.
 */
function realPath(path: string): string | null {
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    file.normalize();
    return file.path;
  } catch {
    return null;
  }
}

/** The real path of `<dataDir>/workspace/home/widgets/<id>/display.html`, confined to the widget's folder. */
function sourcePath(dataDir: string, id: string): string | null {
  if (!ID_WIDGET.test(id)) return null;
  const widgetsDir = PathUtils.join(dataDir, "workspace", "home", "widgets");
  const folder = PathUtils.join(widgetsDir, id);
  const root = realPath(widgetsDir);
  const realFolder = realPath(folder);
  const realFile = realPath(PathUtils.join(folder, "display.html"));
  if (!root || !realFolder || !realFile) return null;
  return realFolder.startsWith(root + "/") && realFile.startsWith(realFolder + "/") ? realFile : null;
}

/**
 * The widget guard, run in the page world from the served copy before the widget's own scripts (the RessacFrame actor
 * only forwards events; it does not touch the page). Self-contained (no imports, no `win`: it uses the page's `window`),
 * serialized with `toString()`, the network-hint pattern passed as its argument. The WebRTC globals go last; the
 * parent's peer connection blocker denies a frame's WebRTC whatever the guard did.
 */
function widgetGuard(pattern: string): void {
  const w = window as unknown as Record<string, any>;
  const deny = (what: string): never => {
    throw new TypeError(`Refusé dans l'affichage d'un widget : ${what}`);
  };
  const hint = new RegExp(pattern, "i");
  const containsHint = (html: string) => {
    let before: string;
    let x = html;
    do {
      before = x;
      x = x.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|amp|quot|apos));?/gi, (_m, dec?: string, hex?: string, name?: string) => {
        if (name) return ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" } as Record<string, string>)[name.toLowerCase()]!;
        const n = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : String.fromCharCode(0xfffd);
      });
    } while (x !== before);
    return hint.test(x);
  };
  // No catch: a policy that cannot be created fails the whole guard, and no link then opens.
  w.trustedTypes?.createPolicy("default", {
    createHTML: (html: string) => (containsHint(String(html)) ? deny("<link>, <meta http-equiv> ou règles de spéculation") : html),
    createScript: () => deny("code en texte (URL javascript:, gestionnaire en attribut, texte d'un script)"),
    createScriptURL: () => deny("script externe"),
  });
  const tags = ["link", "meta"];
  const localName = (n: unknown) => String(n).toLowerCase().split(":").pop() ?? "";
  const D = w.Document.prototype;
  const create = D.createElement;
  const createNS = D.createElementNS;
  const replace = (proto: any, name: string, f: (...a: any[]) => unknown) => {
    Object.defineProperty(proto, name, { configurable: true, writable: true, value: f });
  };
  replace(D, "createElement", function (this: unknown, name: unknown, o?: unknown) {
    if (tags.includes(localName(name))) return deny(`<${String(name)}>`);
    return create.call(this, name, o);
  });
  replace(D, "createElementNS", function (this: unknown, ns: unknown, name: unknown, o?: unknown) {
    if (tags.includes(localName(name))) return deny(`<${String(name)}>`);
    return createNS.call(this, ns, name, o);
  });
  // Structural rule, whatever the path (createDocument then adoptNode, DOMParser, template, cloneNode…): no <link>
  // nor <meta>, alone or inside a fragment, enters a document. The accessors are taken now, before the widget.
  const selector = tags.join(",");
  const forbiddenIn = (n: any): boolean => {
    if (!n || typeof n !== "object") return false;
    let t: number;
    try {
      t = n.nodeType;
    } catch {
      return false; // not a node (text given to append): nothing to check
    }
    if (t === 1) return tags.includes(String(n.localName).toLowerCase()) || n.querySelector(selector) !== null;
    if (t === 11) return n.querySelector(selector) !== null;
    return false;
  };
  const keep = (proto: any, names: string[]) => {
    if (!proto) return;
    for (const name of names) {
      const f = proto[name];
      if (typeof f !== "function") continue;
      replace(proto, name, function (this: unknown, ...a: unknown[]) {
        if (a.some(forbiddenIn)) return deny("<link> ou <meta> inséré dans la page");
        return f.apply(this, a);
      });
    }
  };
  keep(w.Node.prototype, ["appendChild", "insertBefore", "replaceChild"]);
  const children = ["append", "prepend", "replaceChildren"];
  const neighbors = ["before", "after", "replaceWith"];
  keep(w.Element.prototype, [...children, ...neighbors, "insertAdjacentElement"]);
  keep(D, children);
  keep(w.DocumentFragment.prototype, children);
  keep(w.CharacterData?.prototype, neighbors);
  keep(w.DocumentType?.prototype, neighbors);
  keep(w.Range?.prototype, ["insertNode", "surroundContents"]);
  // execCommand("insertHTML") is not a Trusted Types sink.
  const command = D.execCommand;
  if (typeof command === "function")
    replace(D, "execCommand", function (this: unknown, name: unknown, ...a: unknown[]) {
      if (String(name).toLowerCase() === "inserthtml" && containsHint(String(a[1] ?? ""))) return deny("<link>, <meta http-equiv> ou règles de spéculation");
      return command.call(this, name, ...a);
    });
  const R = w.CustomElementRegistry?.prototype;
  if (R) {
    const define = R.define;
    replace(R, "define", function (this: unknown, name: unknown, cls: unknown, o?: { extends?: unknown }) {
      if (o && tags.includes(localName(o.extends))) return deny(`élément qui étend <${String(o.extends)}>`);
      return define.call(this, name, cls, o);
    });
  }
  // Firefox: a sandboxed resource frame cannot post to its chrome parent (measured: Permission denied to access
  // property "postMessage"). The widget's link goes through this page-world helper, a custom event the chrome listens for.
  w.ressacOpen = (url: unknown) => w.dispatchEvent(new CustomEvent("ressac-open", { detail: String(url) }));
  // Widgets written before the rename to Ressac call it by its old name.
  w.webaiosOpen = w.ressacOpen;
  // The home theme (widgetMessage's `theme`) becomes the kit's tokens on the root; a message without it clears them.
  const themeTokens = { text: "--r-text", muted: "--r-muted", accent: "--r-accent", line: "--r-line" } as const;
  w.addEventListener("message", (e: MessageEvent) => {
    if (e.data?.type !== "widget") return;
    const style = w.document.documentElement.style;
    for (const [key, token] of Object.entries(themeTokens)) {
      const value = e.data.theme?.[key];
      if (typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)) style.setProperty(token, value);
      else style.removeProperty(token);
    }
  });
  // Last: see the comment on widgetGuard.
  const absents = [
    "RTCPeerConnection",
    "webkitRTCPeerConnection",
    "RTCDataChannel",
    "RTCSessionDescription",
    "RTCIceCandidate",
    "RTCRtpSender",
    "RTCRtpReceiver",
    "RTCRtpTransceiver",
    "RTCDtlsTransport",
    "RTCIceTransport",
    "RTCSctpTransport",
    "RTCCertificate",
    "RTCDTMFSender",
    "RTCEncodedAudioFrame",
    "RTCEncodedVideoFrame",
    "RTCRtpScriptTransform",
    "RTCPeerConnectionIceEvent",
    "RTCDataChannelEvent",
    "RTCTrackEvent",
    "WebTransport",
    "XSLTProcessor",
  ];
  for (const name of absents) {
    try {
      // Own non-configurable value: the global lives on Window.prototype, so deleting it does not shadow it.
      Object.defineProperty(w, name, { value: undefined, configurable: false, writable: false });
    } catch {
      // already a non-configurable own property: nothing more to do
    }
  }
  for (const [proto, name] of [
    [w.Element?.prototype, "setHTML"],
    [w.ShadowRoot?.prototype, "setHTML"],
    [w.Document, "parseHTML"],
  ] as const) {
    try {
      if (proto) delete (proto as any)[name];
    } catch {
      // ditto
    }
  }
}

/** The guard's `<script>`, injected into the served copy after the CSP meta: the page parser runs it first. */
const GUARD_SCRIPT = `<script>(${widgetGuard.toString()})(${JSON.stringify(NETWORK_HINTS_PATTERN)});</script>`;

/** Whitespace, leading comments and an optional doctype: everything the guard must be inserted after. */
const DOC_PREFIX = /^\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype[^>]*>\s*)?/i;

/**
 * The served text: the CSP meta (`csp`) then the guard, then `extra` (a widget's style kit, an app home's bridge), after any
 * doctype (the doctype stays the first token, no quirks mode) and before any other element; displayDenied() if the
 * HTML contains a network hint.
 */
export function displayServed(html: string, csp = CSP_WIDGET, extra = ""): string {
  if (containsNetworkHint(html)) return displayDenied();
  const prefix = html.match(DOC_PREFIX)?.[0] ?? "";
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  return `${prefix}${meta}${GUARD_SCRIPT}${extra}${html.slice(prefix.length)}`;
}

/**
 * Prepares a widget's display: writes its sanitized copy if the source's mtime changed, then sets the
 * shared frames substitution. Returns the frame's URL, or null if the display is absent or leaves its
 * folder.
 */
export async function prepareWidget(dataDir: string, id: string): Promise<string | null> {
  const source = sourcePath(dataDir, id);
  if (!source) return null;
  let mtime: string;
  try {
    const info = await IOUtils.stat(source);
    mtime = copyKey(info.lastModified, info.size);
  } catch {
    return null;
  }
  try {
    const real = await confinedCopiesFolder(id);
    if (!real) {
      console.warn(`[widget] copies folder of ${id} outside the widgets copies folder: refused`);
      return null;
    }
    const copy = PathUtils.join(real, `display-${mtime}.html`);
    // Same mtime: the copy already exists, it is not rewritten (the URL does not change).
    if (!(await IOUtils.exists(copy))) {
      // shortcut: the source is read by the realpath computed just before; a symlink swapped in by another process
      // between the check and the read is still followed (IOUtils has no O_NOFOLLOW). Upgrade if the widgets folder can
      // be written by an untrusted process.
      // Atomic write (pattern of site-permissions.ts): a frame never reads a half-written copy.
      const temp = `${copy}.${crypto.randomUUID()}.tmp`;
      // shortcut: fonts that cannot be read leave this copy on system fonts until the source changes; a packaged
      // chrome:// file does not fail in practice. Put the fonts' presence in the key if it ever does.
      const kit = kitStyle((await kitFonts()) ?? { display: "", body: "" });
      await IOUtils.writeUTF8(temp, displayServed(await IOUtils.readUTF8(source), CSP_WIDGET, kit), { flush: true });
      await IOUtils.move(temp, copy);
      // A single copy per widget: the previous one is removed.
      for (const old of await IOUtils.getChildren(real)) {
        if (old !== copy && /display-.*\.html$/.test(old)) await IOUtils.remove(old, { ignoreAbsent: true });
      }
    }
    ensureFramesSubstitution();
  } catch (e) {
    console.error(`[widget] copy of ${id} failed:`, e);
    return null;
  }
  return displayUrl(id, mtime);
}

/** The widget no longer exists: removes its copies folder (best effort). */
export async function forgetWidget(_dataDir: string, id: string): Promise<void> {
  if (!ID_WIDGET.test(id)) return;
  await IOUtils.remove(copiesFolder(id), { recursive: true, ignoreAbsent: true }).catch(() => {});
}
