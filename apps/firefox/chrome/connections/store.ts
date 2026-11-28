// The calendars of Agenda (« Votre journée »): their iCal addresses are secrets, kept in Firefox's login manager like
// passwords, never handed to the host whole: it gets the calendar's text, the UI its host.
import { CONNECTIONS_ORIGIN, firefoxLogins, type LoginLike } from "../passwords/settings";
import { localLiteral } from "../agent/local-guard";
import { containerRequests, loadImage } from "../store/site-home";

export { CONNECTIONS_ORIGIN };

const CALENDAR_MAX = 5 * 1024 * 1024;
const CALENDAR_MS = 20_000;
const CALENDAR_START = /^﻿?\s*BEGIN:VCALENDAR/i;

import type { CalendarError } from "../shims/kernel";
export type { CalendarError };
export type CalendarRow = { id: string; profile: string; name: string; host: string };

/** https, no credentials in the address, not the machine nor the local network: checked on every hop. */
// shortcut: by the host's text only (a public name resolving to a local address passes), as site images; upgrade with
// local-guard's isLocalHost on each hop if calendar reads must never reach the local network.
export function calendarUrlAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && !localLiteral(u.hostname);
  } catch {
    return false;
  }
}

/** The host only: what errors and Réglages may name. */
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

export function createCalendars(o: {
  logins: { all(): Promise<LoginLike[]>; add(l: { origin: string; username: string; password: string }): Promise<string>; remove(guid: string): Promise<void>; primaryPassword(): boolean };
  /** The body of an https address; any error (its message may hold the address) is reported as « unreachable ». */
  fetchText(url: string): Promise<string>;
}) {
  /** `<profile>\n<id>\n<name>`; none while a primary password is set: reading would show Firefox's prompt. */
  const entries = async () => {
    if (o.logins.primaryPassword()) return [];
    return (await o.logins.all()).flatMap((l) => {
      const [profile, id, name] = l.username.split("\n");
      return l.origin === CONNECTIONS_ORIGIN && profile && id && name !== undefined ? [{ guid: l.guid, profile, id, name, url: l.password }] : [];
    });
  };
  /** The text of a calendar address, or why not; never the address nor the thrown error. */
  const read = async (url: string): Promise<{ ics: string } | { error: CalendarError }> => {
    if (!calendarUrlAllowed(url)) return { error: "address" };
    let ics: string;
    try {
      ics = await o.fetchText(url);
    } catch {
      return { error: "unreachable" };
    }
    return CALENDAR_START.test(ics) ? { ics } : { error: "not-calendar" };
  };
  return {
    async listCalendars(profile?: string): Promise<CalendarRow[]> {
      // An entry edited in about:logins to a non-address is skipped, never the whole list.
      return (await entries()).flatMap((e) => ((profile === undefined || e.profile === profile) && hostOf(e.url) ? [{ id: e.id, profile: e.profile, name: e.name, host: hostOf(e.url) }] : []));
    },
    /** Read once before it is kept: the host counts its events (Réglages). */
    async addCalendar(profile: string, name: string, url: string): Promise<{ id: string; ics: string } | { error: CalendarError }> {
      if (o.logins.primaryPassword()) return { error: "primary" };
      if (typeof profile !== "string" || !profile || profile.includes("\n") || typeof url !== "string") return { error: "address" };
      // iCloud shares its calendars as webcal://, the same address over https.
      const address = url.trim().replace(/^webcal:\/\//i, "https://");
      const r = await read(address);
      if ("error" in r) return r;
      // Already kept for this profile: the same calendar, not a second copy of its events.
      const same = (await entries()).find((e) => e.profile === profile && e.url === address);
      if (same) return { id: same.id, ics: r.ics };
      const id = crypto.randomUUID();
      const label = String(name ?? "").replace(/\s+/g, " ").trim() || new URL(address).hostname;
      await o.logins.add({ origin: CONNECTIONS_ORIGIN, username: `${profile}\n${id}\n${label}`, password: address });
      return { id, ics: r.ics };
    },
    async removeCalendar(id: string): Promise<void> {
      for (const e of await entries()) if (e.id === id) await o.logins.remove(e.guid);
    },
    /** Each calendar of `profile`, read now. */
    async readCalendars(profile: string): Promise<{ id: string; name: string; host: string; ics?: string; error?: CalendarError }[]> {
      const mine = (await entries()).filter((e) => e.profile === profile);
      return Promise.all(mine.map(async (e) => ({ id: e.id, name: e.name, host: hostOf(e.url), ...(await read(e.url)) })));
    },
  };
}

export type Calendars = ReturnType<typeof createCalendars>;

/** Anonymous (no cookie sent nor kept), every redirect hop checked before it goes, 5 MB and 20 s at most. */
async function firefoxFetchText(url: string): Promise<string> {
  const r = await loadImage(containerRequests(0, { anonymous: true }), url, { allowed: calendarUrlAllowed, cookies: false, max: CALENDAR_MAX, type: /(?:)/, ms: CALENDAR_MS });
  if (!r) throw new Error("unreachable");
  return new TextDecoder().decode(r.body);
}

let shared: Calendars | undefined;
/** The chrome's one instance (Réglages and the host's reads). */
export function calendars(): Calendars {
  return (shared ??= createCalendars({ logins: firefoxLogins(CONNECTIONS_ORIGIN), fetchText: firefoxFetchText }));
}
