/**
 * The system Ressac runs on, read from `navigator.platform` (the UI, the chrome windows and Node have it: « MacIntel »,
 * « Linux x86_64 », « Win32 »), else from Gecko's appinfo (a system module, the store, has no navigator). Read at each
 * call, so a test can set it (test/setup-platform.ts pins macOS).
 */
export type Platform = "mac" | "linux" | "windows";
export const platform = (): Platform => {
  const p = globalThis.navigator?.platform;
  if (p !== undefined) return /^Mac/.test(p) ? "mac" : /^Win/.test(p) ? "windows" : "linux";
  const os: string = (globalThis as { Services?: { appinfo?: { OS?: string } } }).Services?.appinfo?.OS ?? "";
  return os === "Darwin" ? "mac" : os === "WINNT" ? "windows" : "linux";
};

/**
 * A file path written with `/`, in the system's form: the engine refuses `/` in a Windows path (nsLocalFileWin). A plain
 * replace, not PathUtils, keeps the callers loadable by the unit tests.
 */
export const filePath = (path: string, p: Platform = platform()): string => (p === "windows" ? path.replaceAll("/", "\\") : path);

/** Fluent's PLATFORM() values, as Firefox's own: a message selects `[macos]`, `[linux]`, `[windows]` or `*[other]`. */
const FLUENT = { mac: "macos", linux: "linux", windows: "windows" } as const;
export const fluentPlatform = (): (typeof FLUENT)[Platform] => FLUENT[platform()];

/** The main modifier alone (⌘ on macOS, Ctrl on a PC), Shift allowed, Alt and the other modifier not. */
export const accelOnly = (e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }, p: Platform = platform()): boolean =>
  !e.altKey && (p === "mac" ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

/**
 * A terminal's copy key: ⌘C on macOS; Ctrl+Shift+C on a PC, where Ctrl+C interrupts the program, as in every Linux
 * terminal.
 */
export const terminalCopy = (e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, p: Platform = platform()): boolean =>
  e.key.toLowerCase() === "c" && accelOnly(e, p) && (p === "mac" ? !e.shiftKey : e.shiftKey);

/**
 * A paste key that xterm would send to the program as ^V: Ctrl+V on Windows, as in Windows Terminal (Claude Code takes
 * images on Alt+V there). Linux keeps its terminals' Ctrl+Shift+V, which the browser already pastes.
 */
export const terminalPaste = (e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, p: Platform = platform()): boolean =>
  p === "windows" && e.key.toLowerCase() === "v" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey;

/** The computer's processor as Node names it ("x64", "arm64"), read in a page: navigator.oscpu says "Linux x86_64". */
export const hostArch = (): "x64" | "arm64" => (/x86_64|x64|amd64|Win64|WOW64/i.test((globalThis.navigator as { oscpu?: string } | undefined)?.oscpu ?? "") ? "x64" : "arm64");
