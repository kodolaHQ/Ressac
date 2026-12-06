// Browsing visits and history clears as sync records. Pure: the chrome bridge does the I/O.
import { createHash } from "node:crypto";
import { IMPORTED_SPACE, TITLE_MAX } from "../history";

export const HISTORY_KINDS = ["visit", "history-clear"] as const;
const URL_MAX = 2048;

export type VisitData = { url: string; spaceId: string; title: string; lastVisit: string; visits: number };
export type OwnRow = { url: string; spaceId: string; title: string; lastVisit: string; userVisits: number; private: boolean };
export type ClearData = { from: string | null; at: string };

export const visitRecordId = (device: string, spaceId: string, url: string): string =>
  `${device}:${createHash("sha256").update(`${spaceId}\n${url}`).digest("hex").slice(0, 32)}`;

export function parseVisitRecordId(id: string): { device: string; hash: string } | null {
  const m = /^([^:]+):([0-9a-f]{32})$/.exec(id);
  return m ? { device: m[1]!, hash: m[2]! } : null;
}

const isStr = (v: unknown): v is string => typeof v === "string";
// UTC ISO only, as toISOString() writes them: another device's dates are compared as strings here.
const isDate = (v: unknown): v is string => isStr(v) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v) && !Number.isNaN(Date.parse(v));
const isWeb = (u: string) => /^https?:\/\//i.test(u);

/** The row as a record, or null when it must not leave this device. */
export function visitData(row: OwnRow, publicSpaces: ReadonlySet<string>): VisitData | null {
  if (row.userVisits < 1 || row.private || row.spaceId === IMPORTED_SPACE || !publicSpaces.has(row.spaceId)) return null;
  if (!isWeb(row.url) || row.url.length > URL_MAX) return null;
  return { url: row.url, spaceId: row.spaceId, title: row.title.slice(0, TITLE_MAX), lastVisit: row.lastVisit, visits: row.userVisits };
}

/** Another device's visit, checked before it is installed: null when out of bounds. */
export function validVisit(data: unknown): VisitData | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (!isStr(d.url) || !isStr(d.spaceId) || !isStr(d.title) || !isDate(d.lastVisit)) return null;
  if (!Number.isInteger(d.visits) || (d.visits as number) < 1) return null;
  if (d.url.length > URL_MAX || !isWeb(d.url) || d.title.length > TITLE_MAX) return null;
  return { url: d.url, spaceId: d.spaceId, title: d.title, lastVisit: d.lastVisit, visits: d.visits as number };
}

export function validClear(data: unknown): ClearData | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (!isDate(d.at) || !(d.from === null || isDate(d.from))) return null;
  if (d.from !== null && Date.parse(d.from) > Date.parse(d.at)) return null;
  return { from: d.from, at: d.at };
}

/** True when the vault already holds this visit: no put. */
export function sameVisit(a: VisitData, b: unknown): boolean {
  const v = validVisit(b);
  return !!v && v.url === a.url && v.spaceId === a.spaceId && v.title === a.title && v.lastVisit === a.lastVisit && v.visits === a.visits;
}
