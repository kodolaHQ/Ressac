import { afterEach, describe, expect, it } from "vitest";
import { bindingFromKey, bindingLabel, bindingProblem, effectiveBindings, fixedKeyLabel, SHORTCUTS, shortcutLabel, type Binding, type ShortcutId } from "../shared/shortcuts";
import { shortcutFor } from "../chrome/window/keys";
import { accelOnly, platform, terminalCopy, terminalPaste } from "../shared/platform";
import { CALL_SITES, callKey, callKeyInit } from "../shared/call-sites";

const asPlatform = (platform: string) => Object.defineProperty(globalThis.navigator, "platform", { value: platform, configurable: true });
afterEach(() => asPlatform("MacIntel"));

const eff = effectiveBindings({});
/** A physical Linux key press. */
const press = (key: string, code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; super?: boolean } = {}) => ({
  key,
  code,
  ctrlKey: !!mods.ctrl,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
  metaKey: !!mods.super,
});
const linux = (...a: Parameters<typeof press>) => shortcutFor(press(...a), eff, "linux");
const ctrl = (key: string, m: Partial<Binding> = {}): Binding => ({ key, shift: false, alt: false, ctrl: false, meta: true, ...m });

describe("the platform", () => {
  it("follows navigator.platform", () => {
    expect(platform()).toBe("mac");
    asPlatform("Linux x86_64");
    expect(platform()).toBe("linux");
    asPlatform("Linux aarch64");
    expect(platform()).toBe("linux");
    asPlatform("Win32");
    expect(platform()).toBe("windows");
  });
});

describe("shortcutFor on Linux", () => {
  it("Windows follows the same keys", () => {
    expect(shortcutFor(press("t", "KeyT", { ctrl: true }), eff, "windows")).toEqual({ type: "shortcut", r: "command" });
    expect(shortcutFor(press("é", "Digit2", { alt: true }), eff, "windows")).toEqual({ type: "space", n: 2 });
    expect(shortcutFor(press("t", "KeyT", { super: true }), eff, "windows")).toBeNull();
  });

  it("Ctrl plays ⌘'s part for every default binding", () => {
    expect(linux("t", "KeyT", { ctrl: true })).toEqual({ type: "shortcut", r: "command" });
    expect(linux("T", "KeyT", { ctrl: true, shift: true })).toEqual({ type: "reopen" });
    expect(linux("j", "KeyJ", { ctrl: true })).toEqual({ type: "agent" });
    expect(linux("D", "KeyD", { ctrl: true, shift: true })).toEqual({ type: "design" });
    // ⌘ held on a Linux keyboard is Super: the desktop's, never ours.
    expect(linux("t", "KeyT", { super: true })).toBeNull();
    expect(linux("t", "KeyT", { ctrl: true, super: true })).toBeNull();
  });

  it("Ctrl+1–9 picks a tab, Alt+1–9 a space, Ctrl+Tab cycles (digits on the physical key)", () => {
    expect(linux("&", "Digit1", { ctrl: true })).toEqual({ type: "nth", n: 1 });
    expect(linux("é", "Digit2", { alt: true })).toEqual({ type: "space", n: 2 });
    expect(linux("Tab", "Tab", { ctrl: true })).toEqual({ type: "cycle", delta: 1 });
    expect(linux("Tab", "Tab", { ctrl: true, shift: true })).toEqual({ type: "cycle", delta: -1 });
    expect(linux("PageDown", "PageDown", { ctrl: true })).toEqual({ type: "ignore" });
    expect(linux("PageUp", "PageUp", { ctrl: true, shift: true })).toEqual({ type: "ignore" });
  });

  it("plain keys and Alt alone are the page's", () => {
    expect(linux("t", "KeyT")).toBeNull();
    expect(linux("t", "KeyT", { alt: true })).toBeNull();
  });

  it("a remapped binding is matched on Ctrl", () => {
    const b = effectiveBindings({ agent: ctrl("k", { alt: true }) });
    expect(shortcutFor(press("k", "KeyK", { ctrl: true, alt: true }), b, "linux")).toEqual({ type: "agent" });
    expect(shortcutFor(press("j", "KeyJ", { ctrl: true }), b, "linux")).toBeNull();
  });
});

describe("the agent's terminal on Linux", () => {
  const inTerminal = { closest: (sel: string) => (sel === ".xterm" ? {} : null) } as unknown as EventTarget;
  const term = (key: string, code: string, mods: Parameters<typeof press>[2] = {}) => shortcutFor({ ...press(key, code, mods), target: inTerminal }, eff, "linux");
  it("keeps plain Ctrl+letter (Ctrl+W deletes a word, Ctrl+R searches): only leaving it, Shift, Alt or the fixed keys reach Ressac", () => {
    for (const [k, c] of [["w", "KeyW"], ["r", "KeyR"], ["t", "KeyT"], ["e", "KeyE"], ["l", "KeyL"], ["y", "KeyY"]] as const) expect(term(k, c, { ctrl: true })).toBeNull();
    expect(linux("w", "KeyW", { ctrl: true })).not.toBeNull(); // the same key outside the terminal
    expect(term("j", "KeyJ", { ctrl: true })).toEqual({ type: "agent" });
    expect(term("n", "KeyN", { ctrl: true })).toEqual({ type: "window" });
    expect(term("W", "KeyW", { ctrl: true, shift: true })).toEqual({ type: "closeWindow" });
    expect(term("Tab", "Tab", { ctrl: true })).toEqual({ type: "cycle", delta: 1 });
    expect(term("1", "Digit1", { ctrl: true })).toEqual({ type: "nth", n: 1 });
    expect(term("1", "Digit1", { alt: true })).toEqual({ type: "space", n: 1 });
  });
});

describe("bindings on Linux", () => {
  it("a capture reads Ctrl as the main modifier", () => {
    expect(bindingFromKey(press("k", "KeyK", { ctrl: true }), "linux")).toEqual(ctrl("k"));
    expect(bindingFromKey(press("&", "Digit1", { ctrl: true, shift: true }), "linux")).toEqual(ctrl("Digit1", { shift: true }));
    expect(bindingFromKey(press("k", "KeyK", { super: true }), "linux")).toEqual({ key: "k", shift: false, alt: false, ctrl: true, meta: false });
  });

  it("every default is free", () => {
    for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) expect(bindingProblem(id, SHORTCUTS[id].default, eff, "linux"), id).toBeNull();
  });

  it("refuses Super, keys without Ctrl, and the editing, clipboard, tab and desktop keys", () => {
    const reserved = { problem: "reserved" };
    expect(bindingProblem("history", { key: "k", shift: false, alt: true, ctrl: false, meta: false }, eff, "linux")).toEqual({ problem: "modifier" });
    expect(bindingProblem("history", ctrl("k", { ctrl: true }), eff, "linux")).toEqual(reserved);
    for (const key of [..."qcvxazfgpso", "Digit4", "tab", "pageup", "0", "=", "-", " "]) expect(bindingProblem("history", ctrl(key), eff, "linux"), key).toEqual(reserved);
    expect(bindingProblem("history", ctrl("z", { shift: true }), eff, "linux")).toEqual(reserved);
    for (const key of ["arrowleft", "arrowdown", "backspace", "delete", "home", "end"]) {
      expect(bindingProblem("history", ctrl(key), eff, "linux"), key).toEqual(reserved);
      expect(bindingProblem("history", ctrl(key, { shift: true }), eff, "linux"), key).toEqual(reserved);
    }
    for (const key of ["arrowleft", "t", "l", "delete", "backspace", "f2"]) expect(bindingProblem("history", ctrl(key, { alt: true }), eff, "linux"), key).toEqual(reserved);
  });

  it("leaves the keys macOS reserves but Linux does not", () => {
    // ⌘H hides an app on macOS; Ctrl+H is free on Linux. ⌃K is Cocoa's kill-line; Ctrl+Alt+K is free.
    expect(bindingProblem("history", ctrl("h"), eff, "linux")).toBeNull();
    expect(bindingProblem("history", ctrl("k", { alt: true }), eff, "linux")).toBeNull();
    expect(bindingProblem("history", ctrl("Digit3", { shift: true }), eff, "linux")).toBeNull();
    expect(bindingProblem("history", ctrl("t"), eff, "linux")).toEqual({ problem: "taken", by: "command" });
  });
});

describe("labels on Linux", () => {
  it("writes Ctrl+Maj+D in French, Ctrl+Shift+D in English", () => {
    expect(bindingLabel(ctrl("d", { shift: true }), "linux")).toBe("Ctrl+Maj+D");
    expect(bindingLabel(ctrl("d", { shift: true }), "linux", "en")).toBe("Ctrl+Shift+D");
    expect(bindingLabel(ctrl("Digit2", { alt: true }), "linux")).toBe("Ctrl+Alt+2");
    expect(bindingLabel(ctrl(","), "linux")).toBe("Ctrl+,");
    expect(bindingLabel(ctrl("tab"), "linux", "en")).toBe("Ctrl+Tab");
    expect(bindingLabel(ctrl("delete"), "linux")).toBe("Ctrl+Suppr");
    expect(bindingLabel(ctrl("k", { ctrl: true }), "windows")).toBe("Ctrl+Win+K");
  });

  it("an action's label follows the platform and the language shown", () => {
    asPlatform("Linux x86_64");
    expect(shortcutLabel("agent", { settings: { shortcuts: {} }, locale: "fr" })).toBe("Ctrl+J");
    expect(shortcutLabel("reopen", { settings: { shortcuts: {} }, locale: "en-US" })).toBe("Ctrl+Shift+T");
    asPlatform("MacIntel");
    expect(shortcutLabel("reopen", { settings: { shortcuts: {} }, locale: "fr" })).toBe("⇧⌘T");
  });
});

describe("the main modifier outside the window's shortcuts", () => {
  const e = (m: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean }, key = "s") => ({ key, metaKey: !!m.meta, ctrlKey: !!m.ctrl, altKey: !!m.alt, shiftKey: !!m.shift });

  it("accelOnly: ⌘ on macOS, Ctrl on a PC", () => {
    expect(accelOnly(e({ meta: true }), "mac")).toBe(true);
    expect(accelOnly(e({ ctrl: true }), "mac")).toBe(false);
    expect(accelOnly(e({ ctrl: true }), "linux")).toBe(true);
    expect(accelOnly(e({ ctrl: true, shift: true }), "windows")).toBe(true);
    expect(accelOnly(e({ meta: true }), "linux")).toBe(false);
    expect(accelOnly(e({ ctrl: true, alt: true }), "linux")).toBe(false);
  });

  it("the terminal copies on ⌘C, or Ctrl+Shift+C on a PC: Ctrl+C stays the program's interrupt", () => {
    expect(terminalCopy(e({ meta: true }, "c"), "mac")).toBe(true);
    expect(terminalCopy(e({ ctrl: true }, "c"), "linux")).toBe(false);
    expect(terminalCopy(e({ ctrl: true, shift: true }, "C"), "linux")).toBe(true);
    expect(terminalCopy(e({ ctrl: true, shift: true }, "C"), "windows")).toBe(true);
  });

  it("the terminal pastes on Ctrl+V on Windows, as Windows Terminal (Claude Code takes images on Alt+V there); Linux keeps Ctrl+Shift+V", () => {
    expect(terminalPaste(e({ ctrl: true }, "v"), "windows")).toBe(true);
    expect(terminalPaste(e({ ctrl: true }, "V"), "windows")).toBe(true);
    expect(terminalPaste(e({ ctrl: true, shift: true }, "V"), "windows")).toBe(false); // the browser's own paste already
    expect(terminalPaste(e({ ctrl: true, alt: true }, "v"), "windows")).toBe(false);
    expect(terminalPaste(e({ ctrl: true }, "v"), "linux")).toBe(false);
    expect(terminalPaste(e({ meta: true }, "v"), "mac")).toBe(false);
  });
});

describe("a call site's keys", () => {
  const site = (host: string) => CALL_SITES.find((s) => new RegExp(s.host).test(host))!;

  it("Meet and Teams take Ctrl for ⌘ on a PC", () => {
    expect(callKeyInit(callKey(site("meet.google.com"), "mic", "mac"), "mac")).toMatchObject({ key: "d", metaKey: true, ctrlKey: false });
    expect(callKeyInit(callKey(site("meet.google.com"), "mic", "linux"), "linux")).toMatchObject({ key: "d", metaKey: false, ctrlKey: true });
    expect(callKeyInit(callKey(site("teams.microsoft.com"), "camera", "windows"), "windows")).toMatchObject({ key: "O", ctrlKey: true, shiftKey: true });
  });

  it("Zoom has its own PC keys", () => {
    expect(callKeyInit(callKey(site("app.zoom.us"), "mic", "mac"), "mac")).toMatchObject({ key: "A", metaKey: true, shiftKey: true, altKey: false });
    expect(callKeyInit(callKey(site("app.zoom.us"), "mic", "linux"), "linux")).toMatchObject({ key: "a", code: "KeyA", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false });
    expect(callKeyInit(callKey(site("app.zoom.us"), "camera", "windows"), "windows")).toMatchObject({ key: "v", altKey: true });
  });
});

describe("fixed key labels", () => {
  it("macOS symbols, a PC's words in the language shown", () => {
    expect(fixedKeyLabel("recentTabs", "mac")).toBe("⌃Tab / ⌃⇧Tab");
    expect(fixedKeyLabel("recentTabs", "linux", "fr")).toBe("Ctrl+Tab / Ctrl+Maj+Tab");
    expect(fixedKeyLabel("recentTabs", "windows", "en-US")).toBe("Ctrl+Tab / Ctrl+Shift+Tab");
    expect(fixedKeyLabel("nthSpace", "linux")).toBe("Alt+1–9");
    expect(fixedKeyLabel("send", "mac")).toBe("⌘↩");
    expect(fixedKeyLabel("send", "linux", "fr")).toBe("Ctrl+Entrée");
  });
});
