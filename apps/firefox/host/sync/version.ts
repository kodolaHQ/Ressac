import type { Version } from "../../shared/sync.ts";

export type { Version };

/** True when `a` supersedes `b`: higher counter, then greater device id, so every pair has one winner. */
export const newer = (a: Version, b: Version): boolean =>
  a.c !== b.c ? a.c > b.c : a.d > b.d;

/** The counter for a local write: past both what this device has and what it has seen. */
export const tick = (counter: number, seen: number): number => Math.max(counter, seen) + 1;
