import type { Platform } from "./platform";

/** A key a call site listens for, as its own keyboard shortcut. */
export interface CallKey {
  key: string;
  code: string;
  keyCode: number;
  /** The main modifier: ⌘ on macOS, Ctrl on a PC (Linux, Windows). */
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/** A site whose calls get the mini player's microphone and camera buttons. */
export interface CallSite {
  /** A regular expression on the page's host name. */
  host: string;
  mic: CallKey;
  camera: CallKey;
  /** The site's own keys on a PC, when they are not the macOS ones with Ctrl for ⌘. */
  pc?: { mic: CallKey; camera: CallKey };
  /** The site's own microphone then camera buttons, each with `data-is-muted`: the state the site shows. */
  buttons?: string;
}

/** The key to press for `which` on this system. */
export const callKey = (site: CallSite, which: "mic" | "camera", platform: Platform): CallKey => (platform === "mac" ? site[which] : (site.pc?.[which] ?? site[which]));

/** The KeyboardEvent fields that press `k` on this system. */
export const callKeyInit = (k: CallKey, platform: Platform) => ({
  key: k.key,
  code: k.code,
  keyCode: k.keyCode,
  which: k.keyCode,
  metaKey: platform === "mac" && !!k.meta,
  ctrlKey: platform !== "mac" && !!k.meta,
  shiftKey: !!k.shift,
  altKey: !!k.alt,
});

const D: CallKey = { key: "d", code: "KeyD", keyCode: 68, meta: true };
const E: CallKey = { key: "e", code: "KeyE", keyCode: 69, meta: true };
const shifted = (letter: string): CallKey => ({ key: letter, code: `Key${letter}`, keyCode: letter.charCodeAt(0), meta: true, shift: true });

const alt = (letter: string): CallKey => ({ key: letter.toLowerCase(), code: `Key${letter}`, keyCode: letter.charCodeAt(0), alt: true });

/**
 * The sites' own shortcuts (their help pages, 2026-11): macOS's, and a PC's where they differ (Meet and Teams take Ctrl
 * for ⌘; Zoom's are Alt+A and Alt+V). shortcut: the PC keys were not tried in a real call yet. More can be added without
 * a build: pref `ressac.call.sites` (a JSON array).
 */
export const CALL_SITES: CallSite[] = [
  { host: "^meet\\.google\\.com$", mic: D, camera: E, buttons: "button[data-is-muted]" },
  { host: "(^|\\.)teams\\.(microsoft\\.com|live\\.com|cloud\\.microsoft)$", mic: shifted("M"), camera: shifted("O") },
  { host: "(^|\\.)zoom\\.us$", mic: shifted("A"), camera: shifted("V"), pc: { mic: alt("A"), camera: alt("V") } },
];

/** A background tab in a call: whether its microphone and its camera send. */
export interface CallState {
  mic: boolean;
  camera: boolean;
}
