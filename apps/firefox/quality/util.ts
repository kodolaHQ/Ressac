import os from "node:os";

export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The reference folder and the recap name the platform the same way as the journey cards' `platforms` field.
export const platformName = (p: NodeJS.Platform = process.platform): "mac" | "windows" | "linux" => (p === "darwin" ? "mac" : p === "win32" ? "windows" : "linux");

export const defaultQualityDir = (): string => `${os.homedir()}/.ressac-quality`;

/** Thrown by a journey step that cannot be checked here (no login, no cookies): recorded « Pas vérifié » with its French reason, not « Cassé ». */
export class Unverified extends Error {}

// `claude auth status --json` (host/settings.ts trusts its JSON whatever the exit code); unreadable output (Claude Code not installed yet) is not a sign-out.
/** Claude Code's answer to a question when its login can no longer be refreshed (« Login expired · Please run /login »). */
export const claudeExpired = (terminal: string): boolean => /Login expired|Please run \/login/.test(terminal);

export function claudeSignedOut(stdout: string): boolean {
  try {
    return (JSON.parse(stdout) as { loggedIn?: unknown }).loggedIn === false;
  } catch {
    return false;
  }
}
