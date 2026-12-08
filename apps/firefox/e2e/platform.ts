import type { Platform } from "../shared/platform";
import { bindingLabel } from "../shared/shortcuts";

/** The system the tests run on, as the app names it (shared/platform.ts). */
export const PLATFORM: Platform = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux";
export const MAC = PLATFORM === "mac";

/** The value for this system: `mac`'s on macOS, `pc`'s on Linux and Windows (a text the app words per system). */
export const perSystem = <T>(mac: T, pc: T): T => (MAC ? mac : pc);

const MAC_MODIFIERS: Record<string, "ctrl" | "alt" | "shift" | "meta"> = { "⌃": "ctrl", "⌥": "alt", "⇧": "shift", "⌘": "meta" };
const MAC_KEYS: Record<string, string> = { "↩": "enter", "⎋": "escape", "⌫": "backspace", "⇥": "tab", Espace: " " };

/**
 * A binding's label as the app shows it on this system (French), written as on macOS: `keys("⇧⌘S")` is `Ctrl+Maj+S` on a
 * PC. Goes through the app's own bindingLabel.
 */
export function keys(mac: string): string {
  const b = { key: "", shift: false, alt: false, ctrl: false, meta: false };
  let i = 0;
  for (; i < mac.length && MAC_MODIFIERS[mac[i]!]; i++) b[MAC_MODIFIERS[mac[i]!]!] = true;
  const rest = mac.slice(i);
  b.key = MAC_KEYS[rest] ?? (/^\d$/.test(rest) ? `Digit${rest}` : rest.toLowerCase());
  return bindingLabel(b, PLATFORM, "fr");
}

/** The French UI's words for this system (locales' -computer, -file-manager, -key-store-name terms). */
export const COMPUTER = perSystem("Mac", "PC");
export const FILE_MANAGER = MAC ? "le Finder" : PLATFORM === "windows" ? "l'Explorateur de fichiers" : "le gestionnaire de fichiers";
export const KEY_STORE_NAME = MAC ? "Trousseau macOS" : PLATFORM === "windows" ? "Gestionnaire d'identification Windows" : "trousseau de la session";
/** The locales' -docker-app, -reauth and -reauth-start terms (common.ftl), as the French UI shows them on this system. */
export const DOCKER_APP = MAC ? "OrbStack" : PLATFORM === "windows" ? "Docker Desktop" : "Docker";
export const REAUTH = MAC ? "Touch ID" : PLATFORM === "windows" ? "Windows Hello" : "votre mot de passe de session";
export const REAUTH_START = MAC ? "Touch ID" : PLATFORM === "windows" ? "Windows Hello" : "Mot de passe de session";
