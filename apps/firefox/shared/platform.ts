/**
 * The system Ressac runs on, read from `navigator.platform` (the UI, the chrome and Node all have it: « MacIntel »,
 * « Linux x86_64 », « Win32 »). Read at each call, so a test can set it (test/setup-platform.ts pins macOS).
 */
export type Platform = "mac" | "linux" | "windows";
export const platform = (): Platform => {
  const p = globalThis.navigator?.platform ?? "";
  return /^Mac/.test(p) ? "mac" : /^Win/.test(p) ? "windows" : "linux";
};

/** Fluent's PLATFORM() values, as Firefox's own: a message selects `[macos]`, `[linux]`, `[windows]` or `*[other]`. */
const FLUENT = { mac: "macos", linux: "linux", windows: "windows" } as const;
export const fluentPlatform = (): (typeof FLUENT)[Platform] => FLUENT[platform()];
