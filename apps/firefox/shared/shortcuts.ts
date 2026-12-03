import { platform, type Platform } from "./platform";
import type { Shortcut } from "../chrome/window/keys";

/**
 * The keyboard's conventions: macOS (⌘ is the main modifier, ⌃ a second one), or a PC, Linux and Windows alike (Ctrl is
 * the main one; Super, the Windows key, belongs to the desktop and is never bound). Read at each call, so a test can set
 * `navigator.platform`.
 */
export type KeyPlatform = Platform;
export const keyPlatform = platform;

export type KeyEvent = { key: string; code: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean };

/**
 * A key event in the bindings' terms: `metaKey` is the main modifier (⌘, or Ctrl on a PC), `ctrlKey` the second one
 * (⌃ on macOS; on a PC the Super / Windows key, which every binding refuses).
 */
export const logicalKeys = (e: KeyEvent, p: KeyPlatform = keyPlatform()): KeyEvent =>
  p === "mac"
    ? { key: e.key, code: e.code, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey }
    : { key: e.key, code: e.code, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.metaKey, metaKey: e.ctrlKey };

/**
 * A key combination: `key` is the lowercase `e.key`, or `Digit1`…`Digit9` for a digit (read on the physical key, AZERTY).
 * `meta` is the main modifier (⌘, or Ctrl on a PC) and `ctrl` the second one (⌃, macOS only): see `logicalKeys`.
 */
export interface Binding {
  key: string;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
}

const b = (key: string, mods: "" | "s" = ""): Binding => ({ key, shift: mods === "s", alt: false, ctrl: false, meta: true });

/** Every remappable action (`label` is its message id). ⌘1–9, ⌃1–9 and ⌃Tab are fixed and not listed. */
export const SHORTCUTS = {
  command: { label: "sidebar-shortcut-command", default: b("t"), run: { type: "shortcut", r: "command" } },
  address: { label: "sidebar-shortcut-address", default: b("l"), run: { type: "shortcut", r: "address" } },
  closeTab: { label: "sidebar-shortcut-closeTab", default: b("w"), run: { type: "shortcut", r: "closeTab" } },
  jumpTab: { label: "sidebar-shortcut-jumpTab", default: b("e"), run: { type: "shortcut", r: "jumpTab" } },
  back: { label: "sidebar-shortcut-back", default: b("["), run: { type: "navigate", c: "back" } },
  forward: { label: "sidebar-shortcut-forward", default: b("]"), run: { type: "navigate", c: "forward" } },
  reload: { label: "sidebar-shortcut-reload", default: b("r"), run: { type: "navigate", c: "reload" } },
  newWindow: { label: "sidebar-shortcut-newWindow", default: b("n"), run: { type: "window" } },
  agent: { label: "sidebar-shortcut-agent", default: b("j"), run: { type: "agent" } },
  history: { label: "sidebar-shortcut-history", default: b("y"), run: { type: "panel", p: "history" } },
  settings: { label: "sidebar-shortcut-settings", default: b(","), run: { type: "settings" } },
  reopen: { label: "sidebar-shortcut-reopen", default: b("t", "s"), run: { type: "reopen" } },
  reloadHard: { label: "sidebar-shortcut-reloadHard", default: b("r", "s"), run: { type: "navigate", c: "reloadHard" } },
  closeWindow: { label: "sidebar-shortcut-closeWindow", default: b("w", "s"), run: { type: "closeWindow" } },
  downloads: { label: "sidebar-shortcut-downloads", default: b("j", "s"), run: { type: "panel", p: "downloads" } },
  compact: { label: "sidebar-shortcut-compact", default: b("s", "s"), run: { type: "compact" } },
  apps: { label: "sidebar-shortcut-apps", default: b("a", "s"), run: { type: "apps" } },
  design: { label: "sidebar-shortcut-design", default: b("d", "s"), run: { type: "design" } },
} satisfies Record<string, { label: string; default: Binding; run: Shortcut }>;

export type ShortcutId = keyof typeof SHORTCUTS;
export const SHORTCUT_IDS = Object.keys(SHORTCUTS) as ShortcutId[];

export type Bindings = Record<ShortcutId, Binding>;

export function effectiveBindings(overrides: Partial<Record<ShortcutId, Binding>>): Bindings {
  return Object.fromEntries(SHORTCUT_IDS.map((id) => [id, overrides[id] ?? SHORTCUTS[id].default])) as Bindings;
}

export const sameBinding = (x: Binding, y: Binding): boolean => x.key === y.key && x.shift === y.shift && x.alt === y.alt && x.ctrl === y.ctrl && x.meta === y.meta;

export function isBinding(v: unknown): v is Binding {
  const o = v as Binding;
  return !!o && typeof o.key === "string" && o.key !== "" && typeof o.shift === "boolean" && typeof o.alt === "boolean" && typeof o.ctrl === "boolean" && typeof o.meta === "boolean";
}

export const pickBinding = ({ key, shift, alt, ctrl, meta }: Binding): Binding => ({ key, shift, alt, ctrl, meta });

// ⌘+ and ⌘= are the same zoom key, with or without ⇧.
const RESERVED_ANY_SHIFT = ["+", "=", "-", "−", "0", "tab", "`"];
const RESERVED_PLAIN = ["q", "h", "m", "c", "v", "x", "a", "z", "f", "g", "p", "s", "o"];
const RESERVED_CMD_EDIT = ["arrowleft", "arrowright", "arrowup", "arrowdown", "backspace", "delete"];
const RESERVED_CTRL_EDIT = [..."aebfnpdhk"];
// The zoom keys are read on the physical key: AZERTY types « à » for ⌘0.
const ZOOM_CODES: Record<string, string> = { Digit0: "0", Minus: "-", Equal: "=" };

/** The binding a keydown makes: a digit is read on the physical key (AZERTY types « & » for the 1 key), so are the zoom keys. */
export const bindingFromKey = (event: KeyEvent, p: KeyPlatform = keyPlatform()): Binding => {
  const e = logicalKeys(event, p);
  return {
    key: /^Digit[1-9]$/.test(e.code) ? e.code : (ZOOM_CODES[e.code] ?? e.key.toLowerCase()),
    shift: e.shiftKey,
    alt: e.altKey,
    ctrl: e.ctrlKey,
    meta: e.metaKey,
  };
};

/** Why a binding is refused; the screen words it (this file is also read by the host, which cannot load the messages). */
export type BindingProblem = { problem: "modifier" | "reserved" } | { problem: "taken"; by: ShortcutId };

/** Why a binding cannot be given to `id`: reserved by the system or text editing, no ⌘ or ⌃ (Ctrl on a PC), or another action's. Null when it can. */
export function bindingProblem(id: ShortcutId, binding: Binding, effective: Bindings, p: KeyPlatform = keyPlatform()): BindingProblem | null {
  const reserved = p === "mac" ? reservedOnMac(binding) : reservedOnPc(binding);
  if (reserved) return reserved;
  const other = SHORTCUT_IDS.find((o) => o !== id && sameBinding(effective[o], binding));
  return other ? { problem: "taken", by: other } : null;
}

function reservedOnMac(binding: Binding): BindingProblem | null {
  const { key, shift, alt, ctrl, meta } = binding;
  if (!meta && !ctrl) return { problem: "modifier" };
  const cmdOnly = meta && !ctrl && !alt;
  const fixed = /^Digit[1-9]$/.test(key) && !shift && !alt && meta !== ctrl;
  const ctrlTab = ctrl && !meta && key === "tab";
  if (
    fixed ||
    ctrlTab ||
    (cmdOnly && (RESERVED_ANY_SHIFT.includes(key) || (!shift && RESERVED_PLAIN.includes(key)) || (shift && key === "z"))) ||
    // ⌘ + arrows, ⌫ and ⌦ move and delete in text fields, with or without ⇧ and ⌥.
    (meta && RESERVED_CMD_EDIT.includes(key)) ||
    // The Cocoa ⌃ editing keys (⌃A, ⌃E, ⌃K…), ⌃ + arrows (Mission Control).
    (ctrl && !meta && (RESERVED_CTRL_EDIT.includes(key) || key.startsWith("arrow"))) ||
    // Full screen, emoji picker.
    (ctrl && meta && (key === "f" || key === " ")) ||
    // Consumed by the window before the bindings are read (keys.ts): a binding there would never fire.
    (meta && !ctrl && !alt && (key === "{" || key === "}")) ||
    (ctrl && !meta && !alt && (key === "pageup" || key === "pagedown"))
  )
    return { problem: "reserved" };
  return null;
}

// A PC (Linux, Windows): Ctrl is the main modifier (`meta` in a binding). The same clipboard, undo, find, print, save, open,
// quit and zoom keys as on macOS; Ctrl+H stays free (⌘H hides the app on macOS). Ctrl+Y is redo only on Windows (Linux:
// Ctrl+Shift+Z): it stays the history's default. shortcut: on Windows it should be reserved, with another history default.
const LINUX_RESERVED_PLAIN = ["q", "c", "v", "x", "a", "z", "f", "g", "p", "s", "o"];
const LINUX_EDIT = ["arrowleft", "arrowright", "arrowup", "arrowdown", "backspace", "delete", "home", "end"];
// Ctrl+Alt: the desktops' own (Linux: workspaces on the arrows, a terminal on T, lock on L, logout on Delete, X's zap on
// Backspace; Windows: the secure attention sequence on Delete). AltGr reaches the page as Ctrl+Alt on Windows: those keys
// stay bindable, as Firefox's own Ctrl+Alt ones.
const LINUX_DESKTOP_CTRL_ALT = ["arrowleft", "arrowright", "arrowup", "arrowdown", "t", "l", "d", "delete", "backspace"];

function reservedOnPc(binding: Binding): BindingProblem | null {
  const { key, shift, alt, ctrl: superKey, meta: ctrl } = binding;
  if (!ctrl) return { problem: "modifier" };
  if (
    // Super belongs to the desktop (launcher, tiling, workspaces).
    superKey ||
    // Fixed: Ctrl+1–9 (tabs), Ctrl+Tab (recent tabs), Ctrl+PageUp/PageDown (consumed by the window, keys.ts).
    (/^Digit[1-9]$/.test(key) && !shift && !alt) ||
    key === "tab" ||
    key === "pageup" ||
    key === "pagedown" ||
    // Zoom, with or without Shift.
    (!alt && ["+", "=", "-", "−", "0"].includes(key)) ||
    (!alt && !shift && LINUX_RESERVED_PLAIN.includes(key)) ||
    (!alt && shift && key === "z") ||
    // Ctrl + arrows, Home, End, Backspace and Delete move and delete in text fields, with or without Shift.
    (!alt && LINUX_EDIT.includes(key)) ||
    (alt && LINUX_DESKTOP_CTRL_ALT.includes(key)) ||
    (alt && /^f\d+$/.test(key)) ||
    // The input method switch.
    key === " "
  )
    return { problem: "reserved" };
  return null;
}

const KEY_NAMES: Record<string, string> = { " ": "Espace", arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓", enter: "↩", backspace: "⌫", escape: "⎋", tab: "⇥" };
// A PC writes key names, as GNOME, KDE and Windows do (French: Maj, Suppr, Échap…).
const PC_KEY_NAMES: Record<"fr" | "en", Record<string, string>> = {
  fr: { " ": "Espace", arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓", enter: "Entrée", backspace: "Retour arrière", delete: "Suppr", escape: "Échap", tab: "Tab", pageup: "Page préc.", pagedown: "Page suiv.", home: "Début", end: "Fin" },
  en: { " ": "Space", arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓", enter: "Enter", backspace: "Backspace", delete: "Delete", escape: "Esc", tab: "Tab", pageup: "Page Up", pagedown: "Page Down", home: "Home", end: "End" },
};

/**
 * `⇧⌘D` on macOS (its order ⌃⌥⇧⌘), `Ctrl+Maj+D` on a PC (`Ctrl+Shift+D` in English). `language`: the UI's, French
 * when unknown (macOS labels have no words but « Espace »).
 */
export function bindingLabel(x: Binding, p: KeyPlatform = keyPlatform(), language?: string | null): string {
  const digit = /^Digit\d$/.test(x.key) ? x.key.slice(5) : null;
  if (p === "mac") return `${x.ctrl ? "⌃" : ""}${x.alt ? "⌥" : ""}${x.shift ? "⇧" : ""}${x.meta ? "⌘" : ""}${digit ?? KEY_NAMES[x.key] ?? x.key.toUpperCase()}`;
  const lang = language === "en" ? "en" : "fr";
  const parts = [x.meta && "Ctrl", x.ctrl && (p === "windows" ? "Win" : "Super"), x.alt && "Alt", x.shift && (lang === "fr" ? "Maj" : "Shift")].filter((m): m is string => !!m);
  return [...parts, digit ?? PC_KEY_NAMES[lang][x.key] ?? x.key.toUpperCase()].join("+");
}

/** The label of an action's current binding, for tooltips and hints. `state.locale`: the language shown (a PC's key words). */
export const shortcutLabel = (id: ShortcutId, state: { settings: { shortcuts: Partial<Record<ShortcutId, Binding>> }; locale?: string } | undefined): string =>
  bindingLabel(state?.settings.shortcuts[id] ?? SHORTCUTS[id].default, keyPlatform(), state?.locale?.split("-")[0]);

/** The keys no setting changes: each label per system and language. */
export type FixedKey = "nthTab" | "nthSpace" | "recentTabs" | "recentTab" | "send";
const FIXED_KEYS: Record<FixedKey, { mac: string; pc: (shift: string, enter: string) => string }> = {
  nthTab: { mac: "⌘1–9", pc: () => "Ctrl+1–9" },
  nthSpace: { mac: "⌃1–9", pc: () => "Alt+1–9" },
  recentTabs: { mac: "⌃Tab / ⌃⇧Tab", pc: (shift) => `Ctrl+Tab / Ctrl+${shift}+Tab` },
  recentTab: { mac: "⌃Tab", pc: () => "Ctrl+Tab" },
  send: { mac: "⌘↩", pc: (_, enter) => `Ctrl+${enter}` },
};

/** A fixed key's label: `⌃Tab` on macOS, `Ctrl+Tab` on a PC (words in the UI's `language`, French when unknown). */
export function fixedKeyLabel(id: FixedKey, p: KeyPlatform = keyPlatform(), language?: string | null): string {
  if (p === "mac") return FIXED_KEYS[id].mac;
  const en = language?.split("-")[0] === "en";
  return FIXED_KEYS[id].pc(en ? "Shift" : "Maj", en ? "Enter" : "Entrée");
}
