import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { IcalError, parseIcal } from "../../src/connections/ical.js";

// The expected offsets are Paris ones; the zone is read lazily at the first Date use.
process.env.TZ = "Europe/Paris";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const win = (from: string, to: string) => ({ calendar: "Work", from: new Date(from), to: new Date(to) });

describe("parseIcal", () => {
  it("expands a weekly RRULE inside the window only", () => {
    const ev = parseIcal(fx("recurrence.ics"), win("2026-12-14T00:00:00Z", "2026-12-23T00:00:00Z"));
    expect(ev.map((e) => e.title)).toEqual(["Weekly moved", "Weekly"]);
    expect(parseIcal(fx("recurrence.ics"), win("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"))).toHaveLength(1);
  });

  it("EXDATE removes an occurrence", () => {
    const ev = parseIcal(fx("recurrence.ics"), win("2026-12-07T00:00:00Z", "2026-12-09T00:00:00Z"));
    expect(ev).toEqual([]);
  });

  it("RECURRENCE-ID moves one occurrence and the original slot disappears", () => {
    const ev = parseIcal(fx("recurrence.ics"), win("2026-12-15T00:00:00Z", "2026-12-17T00:00:00Z"));
    expect(ev).toHaveLength(1);
    expect(new Date(ev[0]!.start).toISOString()).toBe("2026-12-16T15:00:00.000Z");
    expect(ev[0]!.title).toBe("Weekly moved");
  });

  it("TZID America/New_York 10:00 is 16:00 Europe/Paris in winter", () => {
    const [e] = parseIcal(fx("newyork.ics"), win("2026-12-15T00:00:00Z", "2026-12-16T00:00:00Z"));
    expect(e!.start).toBe("2026-12-15T16:00:00+01:00");
    expect(e!.end).toBe("2026-12-15T17:00:00+01:00");
  });

  it("a daily 09:00 Europe/Paris stays 09:00 on 2026-03-29 and 2026-10-25", () => {
    for (const [day, offset] of [["2026-03-29", "+02:00"], ["2026-10-25", "+01:00"]] as const) {
      const next = new Date(Date.parse(day) + 86_400_000).toISOString();
      const [e] = parseIcal(fx("paris-daily.ics"), win(`${day}T00:00:00Z`, next));
      expect(e!.start).toBe(`${day}T09:00:00${offset}`);
    }
  });

  it("all-day event has allDay true and a date-only start", () => {
    const [e] = parseIcal(fx("allday.ics"), win("2026-12-10T00:00:00Z", "2026-12-11T00:00:00Z"));
    expect(e).toMatchObject({ allDay: true, start: "2026-12-10", title: "Holiday" });
  });

  it("multi-day event overlapping the window is kept", () => {
    const ev = parseIcal(fx("allday.ics"), win("2026-12-02T00:00:00Z", "2026-12-03T00:00:00Z"));
    expect(ev.map((e) => e.title)).toEqual(["Trip"]);
  });

  it("garbage throws IcalError", () => {
    expect(() => parseIcal("not a calendar", win("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"))).toThrow(IcalError);
  });

  it("more than 500 occurrences are capped", () => {
    const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VEVENT\r\nUID:c@t\r\nDTSTART:20260101T080000Z\r\nDTEND:20260101T081000Z\r\nRRULE:FREQ=HOURLY\r\nSUMMARY:Spam\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    expect(parseIcal(ics, win("2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z"))).toHaveLength(500);
  });

  it("carries calendar, visio, location and an https-only link", () => {
    const [g] = parseIcal(fx("google.ics"), win("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"));
    expect(g).toMatchObject({ calendar: "Work", visio: { service: "meet", url: "https://meet.google.com/abc-defg-hij" }, link: "https://calendar.example.com/e/1" });
    const [o] = parseIcal(fx("outlook.ics"), win("2026-12-02T00:00:00Z", "2026-12-03T00:00:00Z"));
    expect(o).toMatchObject({ visio: { service: "teams" }, location: "Salle 4" });
    const [i] = parseIcal(fx("icloud.ics"), win("2026-12-03T00:00:00Z", "2026-12-04T00:00:00Z"));
    expect(i).toMatchObject({ link: null, location: "Cabinet, 12 rue X" });
  });

  it("a runaway rule from years ago returns fast and does not starve other events", () => {
    const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VEVENT\r\nUID:s@t\r\nDTSTART:20150101T000000Z\r\nDTEND:20150101T000001Z\r\nRRULE:FREQ=SECONDLY\r\nSUMMARY:Spam\r\nEND:VEVENT\r\n" +
      "BEGIN:VEVENT\r\nUID:k@t\r\nDTSTART:20261201T100000Z\r\nDTEND:20261201T110000Z\r\nSUMMARY:Real\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    const ev = parseIcal(ics, win("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"));
    expect(ev.map((e) => e.title)).toContain("Real");
  });
  // Unbudgeted, the first rule spent 90 s inside one next() then ran out of memory, and 200 SECONDLY events took 84 s
  // (measured on main before the budget). Bounded at 20 s of CPU: over 4x below both, with room for a loaded Mac
  // (the budget itself costs ~1-2 s). The test timeout catches a regression that never returns.
  const cal = (rule: string, n: number) =>
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\n" +
    Array.from({ length: n }, (_, i) => `BEGIN:VEVENT\r\nUID:r${i}@t\r\nDTSTART:20200101T000000Z\r\nRRULE:${rule}\r\nSUMMARY:R\r\nEND:VEVENT\r\n`).join("") +
    "END:VCALENDAR\r\n";
  const cpuSeconds = (f: () => void) => {
    const t = process.cpuUsage();
    try {
      f();
    } catch (e) {
      expect(e).toBeInstanceOf(IcalError);
    }
    const d = process.cpuUsage(t);
    return (d.user + d.system) / 1e6;
  };

  it("a rule that never matches reads as unreadable, bounded", { timeout: 30_000 }, () => {
    const ics = cal("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30", 1);
    expect(() => parseIcal(ics, win("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z"))).toThrow(IcalError);
    expect(cpuSeconds(() => parseIcal(ics, win("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z")))).toBeLessThan(20);
  });

  it("one budget across events: 200 SECONDLY events read as unreadable, bounded", { timeout: 30_000 }, () => {
    const ics = cal("FREQ=SECONDLY", 200);
    expect(() => parseIcal(ics, win("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z"))).toThrow(IcalError);
    expect(cpuSeconds(() => parseIcal(ics, win("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z")))).toBeLessThan(20);
  });

  it("a YEARLY rule that never matches expands years at the iterator's start: 200 of them read as unreadable, bounded", { timeout: 30_000 }, () => {
    // Unbudgeted on this branch before: 7.3 s for 200 (33 KB), linear, ~18 min for 5 MB; bounded 2.7x below the 7.3 s.
    const ics = cal("FREQ=YEARLY;BYMONTH=4;BYDAY=1MO;BYMONTHDAY=15,16,17,18,19,20,21", 200);
    expect(() => parseIcal(ics, win("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z"))).toThrow(IcalError);
    expect(cpuSeconds(() => parseIcal(ics, win("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z")))).toBeLessThan(2.7);
  });

  it("an ical.js without one of the counted methods reads every recurring calendar as unreadable", async () => {
    for (const missing of ["check_contracting_rules", "expand_year_days"]) {
      vi.resetModules();
      vi.doMock("ical.js", async (original) => {
        const m = (await original()) as { default: { RecurIterator: new (...a: never[]) => object } };
        const Bare = class extends m.default.RecurIterator {};
        Object.defineProperty(Bare.prototype, missing, { value: undefined });
        return { default: { ...m.default, RecurIterator: Bare } };
      });
      const fresh = await import("../../src/connections/ical.js");
      expect(() => fresh.parseIcal(cal("FREQ=DAILY", 1), win("2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z")), missing).toThrow(fresh.IcalError);
      vi.doUnmock("ical.js");
    }
  });

  it("the budget leaves a busy real calendar readable, and the next call starts afresh", { timeout: 30_000 }, () => {
    expect(() => parseIcal(cal("FREQ=SECONDLY", 200), win("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z"))).toThrow(IcalError);
    // 50 open daily events since 2020: ~125k candidates.
    expect(parseIcal(cal("FREQ=DAILY", 50), win("2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z"))).toHaveLength(100);
  });
  it("a feed's VTIMEZONE applies to that feed only: a forged Europe/Paris never shifts another calendar", () => {
    const zone = (to: string) =>
      `BEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nTZOFFSETFROM:${to}\r\nTZOFFSETTO:${to}\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n`;
    const feed = (uid: string, tz: string) =>
      `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\n${tz}BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;TZID=Europe/Paris:20261215T100000\r\nDTEND;TZID=Europe/Paris:20261215T110000\r\nSUMMARY:${uid}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    const forged = feed("a", zone("+0500"));
    const bare = feed("b", ""); // no VTIMEZONE: the event reads in the host's zone
    const real = feed("c", zone("+0100"));
    const w = win("2026-12-15T00:00:00Z", "2026-12-16T00:00:00Z");
    const start = (t: string) => parseIcal(t, w)[0]!.start;
    // Feed A keeps its own (forged) zone, whatever was read before it.
    expect(start(forged)).toBe("2026-12-15T06:00:00+01:00");
    for (const t of [bare, real]) expect(start(t)).toBe("2026-12-15T10:00:00+01:00");
    expect(start(forged)).toBe("2026-12-15T06:00:00+01:00");
    for (const t of [bare, real]) expect(start(t)).toBe("2026-12-15T10:00:00+01:00");
  });
});
