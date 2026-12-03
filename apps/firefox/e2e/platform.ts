import type { Platform } from "../shared/platform";

/** The system the tests run on, as the app names it (shared/platform.ts). */
export const PLATFORM: Platform = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux";
export const MAC = PLATFORM === "mac";

/** The value for this system: `mac`'s on macOS, `pc`'s on Linux and Windows (a text the app words per system). */
export const perSystem = <T>(mac: T, pc: T): T => (MAC ? mac : pc);
