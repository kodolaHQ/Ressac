import type { ProfileForGrant, ShownWidget } from "../shared/api";
import type { BrowserState, ProfileId, WindowId } from "../shared/model";
import { JOURNEE_ID } from "../shared/journee";
import { OUTLOOK_SIGN_IN, type OutlookKind } from "../../../packages/kernel/src/connections/outlook";

// Pure rules of the reads and the home page: the sidebar bundle cannot import
// node:net.

/** The sign-in profiles a read may use: those of the state that no private space uses. */
export function readableProfiles(appState: Pick<BrowserState, "profiles" | "spaces">): string[] {
  const privates = new Set(appState.spaces.filter((e) => e.private).map((e) => e.profile));
  return appState.profiles.map((p) => p.id).filter((id) => !privates.has(id));
}

/** Formats a message in the shown language. Passed in: the host also imports this module and must not load Fluent. */
export type Say = (id: string, args?: Record<string, string>) => string;

/** « Profile of « Personal, Work » » (the spaces that use it), or « Profile « id » » with no space. */
export function profileLabel(state: Pick<BrowserState, "spaces">, id: ProfileId, say: Say): string {
  const spaces = state.spaces.filter((e) => e.profile === id).map((e) => e.name);
  return spaces.length ? say("home-profile-of", { spaces: spaces.join(", ") }) : say("home-profile", { id });
}

/**
 * The profiles a grant may use: never a private space's (even shared with a non-private space).
 * Checked by default: the window's active space's, if it is readable.
 */
export function profilesForGrant(appState: Pick<BrowserState, "profiles" | "spaces" | "windows">, windowId: WindowId | undefined, say: Say): ProfileForGrant[] {
  const win = appState.windows.find((f) => f.id === windowId);
  const active = win ? appState.spaces.find((e) => e.id === win.activeSpace)?.profile : undefined;
  return readableProfiles(appState).map((id) => {
    return { id, label: profileLabel(appState, id, say), isDefault: id === active };
  });
}

/** Copy of `isIP` (chrome/shims/net.ts): 4 or 6 only, without node:net. */
const isIp = (h: string): 0 | 4 | 6 => (/^(\d{1,3}\.){3}\d{1,3}$/.test(h) ? 4 : h.includes(":") && /^[0-9a-f:.]+$/i.test(h) ? 6 : 0);

/** Copy of `adresseLocale` (packages/kernel/src/workflows/acces.ts). */
export function localUrl(hostName: string): boolean {
  const h = hostName.replace(/^\[|\]$/g, "").toLowerCase().replace(/(?<!\.)\.+$/, "");
  if (!h || h === "localhost" || /\.(localhost|local|internal|home\.arpa)$/.test(h)) return true;
  if (isIp(h) === 4) {
    const [a = 0, b = 0] = h.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (isIp(h) === 6) return h === "::" || h === "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:") || h.startsWith("64:ff9b:");
  return false;
}

/** Only a widget's http(s) link opens: no `javascript:`, no `file:`, no machine address (openableUrl). */
export function openableUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return (u.protocol === "http:" || u.protocol === "https:") && !localUrl(u.hostname);
}

/** Built-in widgets whose display may open only links from their last read (fail closed, none before a read). */
export const LINKED_BUILTINS = new Set([JOURNEE_ID, "agenda", "mails", "flux"]);

/** Gmail's sign-in, the one fixed address the Mails widget opens when its data says signed out (spec § 5.1). */
export const GMAIL_SIGN_IN = "https://mail.google.com/";

/**
 * Agenda's visio and event links, Mails' thread links: only what the host put in this profile's data. Plus each signed-out
 * account's provider sign-in (the top-level `signedOut` is any account's, so never read alone).
 */
function connectionLinks(id: string, data: unknown): string[] {
  const d = (data ?? {}) as { events?: unknown; mails?: unknown; accounts?: unknown; gmailFailed?: { signedOut?: unknown }; articles?: unknown };
  // Flux: the articles of the feeds the user added.
  if (id === "flux") return (Array.isArray(d.articles) ? (d.articles as Array<{ link?: unknown }>) : []).map((a) => a?.link).filter((u): u is string => typeof u === "string");
  const events = Array.isArray(d.events) ? (d.events as Array<{ visio?: { url?: unknown } | null; link?: unknown }>) : [];
  const mails = Array.isArray(d.mails) ? (d.mails as Array<{ link?: unknown }>) : [];
  const accounts = id === "mails" && Array.isArray(d.accounts) ? (d.accounts as Array<{ provider?: unknown; kind?: unknown; signedOut?: unknown }>) : [];
  const signIn = accounts
    .filter((a) => a?.signedOut === true)
    .map((a) => (a.provider === "outlook" ? (a.kind === "perso" || a.kind === "pro" ? OUTLOOK_SIGN_IN[a.kind as OutlookKind] : undefined) : GMAIL_SIGN_IN));
  if (id === "mails" && d.gmailFailed?.signedOut === true) signIn.push(GMAIL_SIGN_IN);
  return [...events.flatMap((e) => [e?.visio?.url, e?.link]), ...mails.map((m) => m?.link), ...signIn].filter((u): u is string => typeof u === "string");
}

/**
 * The links of the user's own data: the shipped Agenda, Mails and Flux as the host filled them (a widget in their folder that
 * is not the shipped one gets no data). Opened from them or from Votre journée, they are the user's tab; every other
 * link a tile shows came from a widget the agent may have written.
 */
export function userLinks(widgets: ShownWidget[]): Set<string> {
  return new Set(widgets.flatMap((w) => ("error" in w || !(w.connections || w.flux) ? [] : connectionLinks(w.id, w.data))));
}

/** The links each built-in tile rendered, by tile id: such a tile opens those only. Ordinary widgets are absent. */
export function tileLinks(widgets: ShownWidget[]): Map<string, Set<string>> {
  return new Map(
    widgets.flatMap((w) => {
      if ("error" in w) return [];
      if (w.journee) return [[w.id, new Set(w.journee.links)] as const];
      if (w.connections || w.flux) return [[w.id, new Set(connectionLinks(w.id, w.data))] as const];
      return [];
    }),
  );
}
