import { describe, expect, it, vi } from "vitest";
import type { ShownWidget } from "../shared/api";
import { asksCity, curveShape, onNewDay, emptySources, fillsHome, hourLabel, invitations, joinable, linePos, momentTime, pinChoices, placeMoments, splitTitle, type JourneeMoment, type JourneeView } from "../ui/journee/view";

// The tile's model → view mapping (no Svelte mount: the repo has no component test pattern; Task 8's e2e covers the DOM).
const day = "2026-11-28";
const at = (hm: string, d = day) => new Date(`${d}T${hm}:00`).toISOString();
const moment = (start: string, o: Partial<JourneeMoment> = {}): JourneeMoment => ({ start, allDay: false, title: "x", widget: "a", ...o });

describe("the line from 06:00 to midnight", () => {
  it("places a time by its share of 06:00–24:00; before 06:00 or the day before pins at the start, after at the end", () => {
    expect(linePos(at("06:00"), day)).toBe(0);
    expect(linePos(at("15:00"), day)).toBe(50);
    expect(linePos(at("04:30"), day)).toBe(0);
    expect(linePos(at("22:00", "2026-11-27"), day)).toBe(0);
    expect(linePos(at("01:00", "2026-11-29"), day)).toBe(100);
  });

  it("follows the wall clock on daylight-saving days: 8h sits on the 8h tick", () => {
    const tz = process.env.TZ;
    process.env.TZ = "Europe/Paris";
    try {
      for (const d of ["2026-10-25", "2026-03-29"]) {
        expect(linePos(new Date(`${d}T08:00:00`), d), d).toBeCloseTo((2 / 18) * 100);
        expect(linePos(new Date(`${d}T23:30:00`), d), d).toBeCloseTo((17.5 / 18) * 100);
      }
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it("gives each item a row where neither its bar nor its label overlaps; a span blocks its row to its end", () => {
    const p = placeMoments(
      [moment(at("08:00"), { end: at("10:00") }), moment(at("09:00")), moment(at("14:30")), moment(at("15:00")), moment(at("21:00"))],
      day,
    );
    expect(p.map((x) => x.row)).toEqual([0, 1, 0, 1, 0]);
    expect(p[0]!.width).toBeCloseTo((2 / 18) * 100);
    // The last label near the end slides left to stay inside.
    for (const x of p) expect(x.labelLeft + x.room).toBeLessThanOrEqual(100.0001);
  });

  it("keeps a moment from before 06:00 at the start, and leaves all-day moments for the row above", () => {
    const p = placeMoments([moment(at("05:00")), moment(day, { allDay: true })], day);
    expect(p).toHaveLength(1);
    expect(p[0]!.left).toBe(0);
  });

  it("draws the curve inside its box, with the highest value's place", () => {
    const s = curveShape([{ at: at("06:00"), value: 8 }, { at: at("15:00"), value: 14 }, { at: at("23:00"), value: 9 }], day)!;
    expect(s.line.split(" ")[1]).toBe("500.0,10.0");
    expect(s.top).toEqual({ x: 50, value: 14 });
    expect(curveShape([{ at: at("08:00"), value: 1 }], day)).toBeNull();
  });
});

describe("labels", () => {
  it("writes French hours as 8h and 14h30, spans with a dash, all-day as none", () => {
    expect(hourLabel(at("08:00"), "fr")).toBe("8h");
    expect(hourLabel(at("14:30"), "fr")).toBe("14h30");
    expect(momentTime({ start: at("08:00"), end: at("10:00"), allDay: false }, "fr")).toBe("8h–10h");
    expect(momentTime({ start: day, allDay: true }, "fr")).toBeNull();
  });

  it("splits the title at its first comma, the tone colours the second clause", () => {
    expect(splitTitle("Ça mord à Arcachon, entre 8h et 10h.")).toEqual(["Ça mord à Arcachon,", " entre 8h et 10h."]);
    expect(splitTitle("Pluie toute la journée.")).toEqual(["Pluie toute la journée.", ""]);
  });

  it("offers as « Toujours en titre » the widgets with a verdict this week, and the pinned one", () => {
    const j = { verdictWidgets: ["a", "b"] } as unknown as JourneeView;
    expect(pinChoices(j, undefined)).toEqual(["a", "b"]);
    expect(pinChoices(j, "b")).toEqual(["a", "b"]);
    expect(pinChoices(j, "c")).toEqual(["a", "b", "c"]);
  });
});

describe("« Rejoindre »", () => {
  it("shows from 10 minutes before a meeting with a visio until its end, today only", () => {
    const m = moment(at("10:00"), { end: at("11:00"), visio: "https://meet.google.com/abc-defg-hij" });
    const now = (hm: string) => new Date(at(hm));
    expect(joinable(m, now("09:49"))).toBe(false);
    expect(joinable(m, now("09:50"))).toBe(true);
    expect(joinable(m, now("10:30"))).toBe(true);
    expect(joinable(m, now("11:01"))).toBe(false);
    expect(joinable(m, null)).toBe(false);
    expect(joinable({ ...m, visio: undefined }, now("10:30"))).toBe(false);
    expect(joinable({ ...m, allDay: true }, now("10:30"))).toBe(false);
  });
});

describe("the tile's height and its invitations", () => {
  const view = (o: Partial<JourneeView> = {}) => ({ moments: [], reads: [], later: [], notes: [], days: [], ...o }) as unknown as JourneeView;
  it("fills the home for a day with moments or reads; figures, a curve or « Plus tard » alone size it to their content", () => {
    expect(fillsHome(view())).toBe(false);
    expect(fillsHome(view({ figures: [{ value: "7", label: "", widget: "m" }] } as Partial<JourneeView>))).toBe(false);
    expect(fillsHome(view({ moments: [moment(at("09:00"))] }))).toBe(true);
    expect(fillsHome(view({ reads: [{ title: "t", link: "https://a.fr", widget: "flux" }] } as Partial<JourneeView>))).toBe(true);
    // « Plus tard » alone: the tile keeps its content's height (no band between the hours and « Plus tard »).
    expect(fillsHome(view({ later: [{ day: "2026-12-04", text: "Dentiste", widget: "agenda" }], notes: [{ text: "n", widget: "a" }] } as Partial<JourneeView>))).toBe(false);
    expect(fillsHome(view({ days: [{ day, figures: [], moments: [], notes: [], missing: [] }] }))).toBe(false);
    expect(fillsHome(view({ days: [{ day, figures: [], moments: [moment(at("09:00"))], notes: [], missing: [] }] }))).toBe(true);
  });

  it("invites to connect a hidden, unconnected Agenda or Mails, and to add a first feed", () => {
    const conn = (id: string, empty: boolean, o: object = {}) => ({ id, hidden: true, connections: { profile: "p", empty }, ...o }) as unknown as ShownWidget;
    const flux = (n: number) => ({ id: "flux", flux: { feeds: Array.from({ length: n }, (_, i) => ({ url: `https://f${i}.fr`, title: "f" })) } }) as unknown as ShownWidget;
    expect(invitations([])).toEqual(["flux"]);
    expect(invitations([conn("agenda", true), conn("mails", true), flux(0)])).toEqual(["agenda", "mails", "flux"]);
    // Connected but empty today, a private space, a card on the grid (its own « Brancher »): no invitation.
    expect(invitations([conn("agenda", false), conn("mails", true, { connections: { profile: null, empty: true } }), flux(1)])).toEqual([]);
    expect(invitations([conn("agenda", true, { hidden: undefined }), flux(2)])).toEqual([]);
    // Hidden with its cross: that row only.
    expect(invitations([conn("agenda", true), conn("mails", true), flux(0)], ["mails", "flux"])).toEqual(["agenda"]);
    // Connected, its first read in flight: no invitation either.
    expect(invitations([conn("agenda", true, { connections: { profile: "p", empty: true, reading: true } }), flux(1)])).toEqual([]);
  });

  it("asks the city until one is picked; a newer read still without it (not saved) asks again", () => {
    const meteo = (place: object | null) => [{ id: "meteo-ressac", meteo: { place } }] as unknown as ShownWidget[];
    const before = meteo(null);
    expect(asksCity(before, null)).toBe(true);
    // Picked on this read: hidden while it is the one shown.
    expect(asksCity(before, before)).toBe(false);
    // The host's next read has the city: nothing to ask; it has none (the save failed): asked again.
    expect(asksCity(meteo({ name: "Bordeaux" }), before)).toBe(false);
    expect(asksCity(meteo(null), before)).toBe(true);
    expect(asksCity([], null)).toBe(false);
  });

  it("says a connected Agenda or Mails has nothing in the period, never beside its invitation", () => {
    const conn = (id: string, empty: boolean, o: object = {}) => ({ id, hidden: true, connections: { profile: "p", empty }, ...o }) as unknown as ShownWidget;
    const both = [conn("agenda", false), conn("mails", false)];
    expect(emptySources(both, view({ period: "today" }))).toEqual(["agenda", "mails"]);
    expect(emptySources(both, view({ period: "today", moments: [{ ...moment(at("09:00")), widget: "agenda" }], reads: [{ title: "t", link: "https://a.fr", widget: "mails" }] } as Partial<JourneeView>))).toEqual([]);
    // Another source's moment does not fill the agenda; the week reads its days.
    expect(emptySources(both, view({ period: "today", moments: [{ ...moment(at("09:00")), widget: "meteo" }] }))).toEqual(["agenda", "mails"]);
    expect(emptySources([conn("agenda", false)], view({ period: "week", days: [{ day, figures: [], moments: [{ ...moment(at("09:00")), widget: "agenda" }], notes: [], missing: [] }] }))).toEqual([]);
    // Nothing connected (the invitation's case), a private space, a card on the grid: no line.
    expect(emptySources([conn("agenda", true), conn("mails", false, { connections: { profile: null, empty: false } })], view({ period: "today" }))).toEqual([]);
    expect(emptySources([conn("agenda", false, { hidden: undefined })], view({ period: "today" }))).toEqual([]);
    for (const w of [[conn("agenda", true)], [conn("mails", true)]]) expect(invitations(w).filter((k) => k !== "flux")).toHaveLength(1);
  });
});

describe("the home left open past midnight", () => {
  it("onNewDay calls back once the local day changes, not before; stop ends it", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 10, 28, 23, 58));
      const f = vi.fn();
      const stop = onNewDay(f);
      vi.advanceTimersByTime(60_000);
      expect(f).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2 * 60_000);
      expect(f).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(10 * 60_000);
      expect(f).toHaveBeenCalledTimes(1);
      stop();
      vi.setSystemTime(new Date(2026, 10, 30, 1, 0));
      vi.advanceTimersByTime(60_000);
      expect(f).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
