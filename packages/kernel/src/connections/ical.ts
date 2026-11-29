import ICAL from "ical.js";
import { findVisio, type Visio } from "./visio.js";

export type CalendarEvent = {
  start: string;
  end: string | null;
  allDay: boolean;
  title: string;
  location: string | null;
  calendar: string;
  visio: Visio | null;
  link: string | null;
};

export class IcalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IcalError";
  }
}

const MAX_EVENTS = 500;
// Hard stop per recurring event, so a SECONDLY rule from years ago cannot stall the host.
// shortcut: iterating from DTSTART, an HOURLY rule started ~6 years ago (MINUTELY ~35 days) runs out before the window
// and shows nothing; upgrade by starting the iterator near the window (ical.js fast-forward) if such rules show up.
const MAX_ITERATIONS = 50_000;
// Hard stop per calendar, across all its events and inside each next(): ical.js loops within one next() until a
// candidate passes the BY* rules, so a rule that never matches (BYMONTH=2;BYMONTHDAY=30) never returns, and a YEARLY
// rule that never matches expands every year up to 20000 when the iterator is made. Every candidate goes through
// RecurIterator.check_contracting_rules and every year through expand_year_days: both count. About 2-6 µs each on an
// M5 Pro: a hostile feed blocks the host ~1-2 s, then reads as unreadable.
// shortcut: blocks the host thread for that long; upgrade to a worker with a timeout if feeds this costly show up.
const MAX_CANDIDATES = 300_000;
const COUNTED = ["check_contracting_rules", "expand_year_days"] as const;
const recurIterator = (ICAL as unknown as { RecurIterator?: { prototype: Record<string, unknown> } }).RecurIterator?.prototype;
let candidates = Infinity; // finite only inside parseIcal
// Every counted method must be there to hook, else parseIcal fails closed.
const budgeted = !!recurIterator && COUNTED.every((m) => typeof recurIterator[m] === "function");
if (budgeted)
  for (const m of COUNTED) {
    const original = recurIterator![m] as (...a: unknown[]) => unknown;
    recurIterator![m] = function (this: unknown, ...a: unknown[]) {
      if (--candidates < 0) throw new IcalError("too many recurrence candidates");
      return original.apply(this, a);
    };
  }

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Local-zone ISO with offset, or the bare date for an all-day time. */
function iso(t: ICAL.Time): string {
  if (t.isDate) return `${pad(t.year, 4)}-${pad(t.month)}-${pad(t.day)}`;
  const d = t.toJSDate();
  const off = -d.getTimezoneOffset();
  const sign = off < 0 ? "-" : "+";
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/** An all-day time is a floating date: compare it as local midnight. */
function ms(t: ICAL.Time): number {
  return t.isDate ? new Date(t.year, t.month - 1, t.day).getTime() : t.toJSDate().getTime();
}

export function parseIcal(text: string, o: { calendar: string; from: Date; to: Date }): CalendarEvent[] {
  // Fails closed if an ical.js update renamed the hook: no budget, no recurring read.
  if (!budgeted) throw new IcalError("ical.js has no recurrence hook");
  candidates = MAX_CANDIDATES;
  try {
    return parseBudgeted(text, o);
  } finally {
    candidates = Infinity;
  }
}

function parseBudgeted(text: string, o: { calendar: string; from: Date; to: Date }): CalendarEvent[] {
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(text));
    if (root.name !== "vcalendar") throw new Error("no VCALENDAR");
    // Never register the feed's VTIMEZONEs in ICAL.TimezoneService: it is process-wide, so a feed's forged
    // Europe/Paris would shift every other calendar. ical.js resolves a TZID from this feed's own tree first;
    // a TZID the feed does not define reads in the host's zone.
  } catch (e) {
    throw new IcalError(`unparseable calendar: ${(e as Error).message}`);
  }

  const from = o.from.getTime();
  const to = o.to.getTime();
  const masters = new Map<string, ICAL.Event>();
  const overrides: ICAL.Event[] = [];
  const events: ICAL.Event[] = [];
  for (const v of root.getAllSubcomponents("vevent")) {
    const ev = new ICAL.Event(v);
    events.push(ev);
    if (ev.isRecurrenceException()) overrides.push(ev);
    else masters.set(ev.uid, ev);
  }
  // An override whose master is absent stands alone as a plain event.
  for (const ex of overrides) masters.get(ex.uid)?.relateException(ex);

  const out: Array<CalendarEvent & { at: number }> = [];
  const add = (ev: ICAL.Event, start: ICAL.Time, end: ICAL.Time | null) => {
    const s = ms(start);
    const e = end ? ms(end) : s;
    if (s >= to || (e <= from && !(e === s && s >= from))) return;
    const url = ev.component.getFirstPropertyValue("url")?.toString() ?? "";
    const visio = findVisio({
      conference: ev.component.getFirstPropertyValue("x-google-conference")?.toString()
        ?? ev.component.getFirstPropertyValue("x-microsoft-onlinemeetingurl")?.toString(),
      url,
      location: ev.location || undefined,
      description: ev.description || undefined,
    });
    out.push({
      at: s,
      start: iso(start),
      end: end ? iso(end) : null,
      allDay: start.isDate,
      title: ev.summary || "",
      location: ev.location || null,
      calendar: o.calendar,
      visio,
      link: url.startsWith("https://") ? url : null,
    });
  };

  for (const ev of events) {
    if (ev.isRecurrenceException() && masters.has(ev.uid)) continue;
    if (!ev.isRecurring()) {
      add(ev, ev.startDate, ev.endDate);
      continue;
    }
    const it = ev.iterator();
    const before = out.length;
    let steps = 0;
    for (let next = it.next(); next && steps++ < MAX_ITERATIONS && out.length - before < MAX_EVENTS; next = it.next()) {
      if (ms(next) >= to) break;
      const d = ev.getOccurrenceDetails(next);
      add(d.item, d.startDate, d.endDate);
    }
  }

  out.sort((a, b) => a.at - b.at);
  return out.slice(0, MAX_EVENTS).map(({ at: _at, ...event }) => event);
}
