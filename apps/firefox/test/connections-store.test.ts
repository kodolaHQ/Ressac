import { describe, expect, it, vi } from "vitest";
import { CONNECTIONS_ORIGIN, calendarUrlAllowed, createCalendars } from "../chrome/connections/store";
import { createPasswordSettings } from "../chrome/passwords/settings";

type Stored = { guid: string; origin: string; username: string; password: string };

const ICS = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
const SECRET = "https://calendar.google.com/calendar/ical/x/private-abc/basic.ics";

function setup(fetchText: (url: string) => Promise<string> = async () => ICS, o: { primary?: boolean } = {}) {
  let n = 0;
  const stored: Stored[] = [{ guid: "site", origin: "https://alpha.test", username: "camille", password: "mot-de-passe-test" }];
  const logins = {
    all: vi.fn(async () => stored.map((l) => ({ ...l }))),
    add: vi.fn(async (l: { origin: string; username: string; password: string }) => (stored.push({ guid: `g${++n}`, ...l }), `g${n}`)),
    modify: vi.fn(async () => {}),
    remove: vi.fn(async (guid: string) => void stored.splice(stored.findIndex((l) => l.guid === guid), 1)),
    primaryPassword: vi.fn(() => o.primary ?? false),
  };
  const fetch = vi.fn(fetchText);
  return { c: createCalendars({ logins, fetchText: fetch }), stored, logins, fetch };
}

describe("calendar connections (chrome)", () => {
  it("addCalendar stores the address in the login manager and listCalendars never returns it", async () => {
    const { c, stored, fetch } = setup();
    const r = await c.addCalendar("default", "Travail", SECRET);
    expect(r).toEqual({ id: expect.any(String), ics: ICS });
    const id = (r as { id: string }).id;
    expect(fetch).toHaveBeenCalledWith(SECRET);
    expect(stored.at(-1)).toMatchObject({ origin: CONNECTIONS_ORIGIN, username: `default\n${id}\nTravail`, password: SECRET });
    await c.addCalendar("perso", "Famille", "https://example.test/a.ics");
    const all = await c.listCalendars();
    expect(all).toEqual([
      { id, profile: "default", name: "Travail", host: "calendar.google.com" },
      { id: expect.any(String), profile: "perso", name: "Famille", host: "example.test" },
    ]);
    expect(JSON.stringify(all)).not.toContain("private-abc");
    expect(await c.listCalendars("perso")).toHaveLength(1);
    await c.removeCalendar(id);
    expect(await c.listCalendars("default")).toEqual([]);
    expect(stored.map((l) => l.guid)).toContain("site");
  });

  it("one entry edited to a non-address is skipped, the others still list", async () => {
    const { c, stored } = setup();
    await c.addCalendar("default", "Travail", SECRET);
    stored.push({ guid: "bad", origin: CONNECTIONS_ORIGIN, username: "default\nbad\nAbîmé", password: "pas une adresse" });
    expect((await c.listCalendars()).map((r) => r.name)).toEqual(["Travail"]);
  });

  it("the same address added twice for a profile is kept once (another profile gets its own)", async () => {
    const { c, stored } = setup();
    const first = await c.addCalendar("default", "Travail", SECRET);
    expect(await c.addCalendar("default", "Encore", `  ${SECRET} `)).toEqual(first);
    expect(stored).toHaveLength(2);
    await c.addCalendar("perso", "Travail", SECRET);
    expect((await c.listCalendars()).map((r) => r.profile)).toEqual(["default", "perso"]);
  });

  it("addCalendar refuses http and local hosts", async () => {
    const { c, stored, fetch } = setup();
    for (const url of ["http://calendar.google.com/a.ics", "https://127.0.0.1/a.ics", "https://localhost/a.ics", "https://box.local/a.ics", "https://user:pw@example.test/a.ics", "pas une adresse"])
      expect(await c.addCalendar("default", "X", url)).toEqual({ error: "address" });
    expect(fetch).not.toHaveBeenCalled();
    expect(stored).toHaveLength(1);
    expect(calendarUrlAllowed("https://calendar.google.com/a.ics")).toBe(true);
  });

  it("addCalendar takes a webcal:// address (iCloud) as https", async () => {
    const { c, stored, fetch } = setup();
    await c.addCalendar("default", "iCloud", "webcal://p01-caldav.icloud.com/published/2/abc");
    expect(fetch).toHaveBeenCalledWith("https://p01-caldav.icloud.com/published/2/abc");
    expect(stored.at(-1)!.password).toBe("https://p01-caldav.icloud.com/published/2/abc");
    expect(await c.addCalendar("default", "X", "webcal://127.0.0.1/a.ics")).toEqual({ error: "address" });
  });

  it("addCalendar refuses a body that is not a calendar, and stores nothing", async () => {
    const { c, stored } = setup(async () => "<html>Connexion</html>");
    expect(await c.addCalendar("default", "X", SECRET)).toEqual({ error: "not-calendar" });
    expect(stored).toHaveLength(1);
    const bom = setup(async () => `﻿  \r\n${ICS}`);
    expect(await bom.c.addCalendar("default", "X", SECRET)).toMatchObject({ ics: expect.stringContaining("BEGIN:VCALENDAR") });
  });

  it("a fetch error containing the address is reported with the host only", async () => {
    const fail = async () => {
      throw new TypeError(`NetworkError when attempting to fetch resource. ${SECRET}`);
    };
    const { c } = setup(fail);
    const added = await c.addCalendar("default", "X", SECRET);
    expect(added).toEqual({ error: "unreachable" });
    // Stored by hand: a later read that fails.
    const ok = setup();
    await ok.c.addCalendar("default", "Travail", SECRET);
    ok.fetch.mockImplementation(fail);
    const read = await ok.c.readCalendars("default");
    expect(read).toEqual([{ id: expect.any(String), name: "Travail", host: "calendar.google.com", error: "unreachable" }]);
    expect(JSON.stringify([added, read, await ok.c.listCalendars()])).not.toContain("private-abc");
  });

  it("readCalendars reads only the profile's calendars", async () => {
    const { c } = setup();
    await c.addCalendar("default", "Travail", SECRET);
    await c.addCalendar("perso", "Famille", "https://example.test/a.ics");
    expect(await c.readCalendars("perso")).toEqual([{ id: expect.any(String), name: "Famille", host: "example.test", ics: ICS }]);
  });

  it("a primary password: nothing is read nor added (reading would prompt for it)", async () => {
    const { c, logins } = setup(undefined, { primary: true });
    expect(await c.addCalendar("default", "X", SECRET)).toEqual({ error: "primary" });
    expect(await c.listCalendars()).toEqual([]);
    expect(await c.readCalendars("default")).toEqual([]);
    expect(logins.all).not.toHaveBeenCalled();
  });

  it("password settings list hides chrome://ressac-connections entries", async () => {
    const stored: Stored[] = [
      { guid: "a", origin: "https://alpha.test", username: "camille", password: "p" },
      { guid: "b", origin: CONNECTIONS_ORIGIN, username: "default\nid\nTravail", password: SECRET },
    ];
    const s = createPasswordSettings({
      logins: { all: async () => stored, add: async () => "n", modify: async () => {}, remove: async () => {}, primaryPassword: () => false },
      reauth: async () => true,
      copy: () => {},
    });
    expect((await s.list()).map((l) => l.guid)).toEqual(["a"]);
    const { token } = (await s.unlock("r"))!;
    expect(await s.reveal(token, "b")).toBeNull();
    expect(await s.remove(token, "b")).toEqual({ ok: false, error: "missing" });
  });
});
