process.env.TZ = "Europe/Paris";

import { expect, test } from "vitest";
import { composeJournee } from "../../src/home/journee.js";
import type { ResumeItems } from "../../src/home/resume.js";

const now = new Date("2026-11-28T07:40:00"); // Saturday, local
const at = (s: string) => new Date(s);

function items(p: Partial<ResumeItems> = {}): ResumeItems {
  return { verdicts: [], figures: [], curve: [], moments: [], reads: [], later: [], dropped: {}, ...p };
}
let order = 0;
const src = (id: string, p: Partial<ResumeItems>) => ({ id, name: id[0]!.toUpperCase() + id.slice(1), order: order++, items: items(p) });

test("title rule: bon or mauvais beats neutre, then earliest start, then order", () => {
  const j = composeJournee(
    [
      src("meteo", { verdicts: [{ day: "2026-11-28", text: "Doux.", ton: "neutre", start: at("2026-11-28T06:00:00") }] }),
      src("peche", { verdicts: [{ day: "2026-11-28", text: "Ça mord.", ton: "bon", start: at("2026-11-28T10:00:00") }] }),
      src("surf", { verdicts: [{ day: "2026-11-28", text: "Plat.", ton: "mauvais", start: at("2026-11-28T08:00:00") }] }),
      src("velo", { verdicts: [{ day: "2026-11-28", text: "Sec.", ton: "bon" }] }),
    ],
    { now, period: "today" },
  );
  expect(j.title).toEqual({ text: "Plat.", ton: "mauvais", widget: "surf" });
  expect(j.summary.map((s) => s.widget)).toEqual(["peche", "velo"]);

  const tie = composeJournee(
    [
      src("b", { verdicts: [{ day: "2026-11-28", text: "B.", ton: "bon" }] }),
      src("a", { verdicts: [{ day: "2026-11-28", text: "A.", ton: "bon" }] }),
    ],
    { now, period: "today" },
  );
  expect(tie.title?.widget).toBe("b");
});

test("title rule: an upcoming start beats a past one", () => {
  const nine = new Date("2026-11-28T09:00:00");
  const j = composeJournee(
    [
      src("matin", { verdicts: [{ day: "2026-11-28", text: "Passé.", ton: "bon", start: at("2026-11-28T07:00:00") }] }),
      src("midi", { verdicts: [{ day: "2026-11-28", text: "À venir.", ton: "bon", start: at("2026-11-28T10:00:00") }] }),
    ],
    { now: nine, period: "today" },
  );
  expect(j.title?.widget).toBe("midi");
});

test("a span from yesterday is today only if it reaches 06:00", () => {
  const j = composeJournee(
    [
      src("nuit", {
        moments: [
          { start: at("2026-11-27T22:00:00"), end: at("2026-11-28T07:00:00"), allDay: false, title: "Jusqu'à 7h" },
          { start: at("2026-11-27T22:00:00"), end: at("2026-11-28T05:00:00"), allDay: false, title: "Jusqu'à 5h" },
        ],
      }),
    ],
    { now, period: "today" },
  );
  expect(j.moments.map((m) => m.title)).toEqual(["Jusqu'à 7h"]);
});

test("a week across the DST change has 7 distinct days", () => {
  const j = composeJournee([], { now: new Date("2027-03-26T12:00:00"), period: "week" });
  expect(j.days.map((d) => d.day)).toEqual(["2027-03-26", "2027-03-27", "2027-03-28", "2027-03-29", "2027-03-30", "2027-03-31", "2027-04-01"]);
});

test("pinned source wins the title when it has a verdict for the period", () => {
  const s = [
    src("peche", { verdicts: [{ day: "2026-11-28", text: "Ça mord.", ton: "bon" }] }),
    src("meteo", { verdicts: [{ day: "2026-11-28", text: "Doux.", ton: "neutre" }, { day: "2026-11-29", text: "Pluie.", ton: "neutre" }] }),
    src("agenda", {}),
  ];
  expect(composeJournee(s, { now, period: "today", pinned: "meteo" }).title?.widget).toBe("meteo");
  // A pinned source without a verdict for the period leaves the rule alone.
  expect(composeJournee(s, { now, period: "today", pinned: "agenda" }).title?.widget).toBe("peche");
});

test("losing verdicts go to summary, at most 2", () => {
  const s = ["a", "b", "c", "d"].map((id) => src(id, { verdicts: [{ day: "2026-11-28", text: id, ton: "neutre" }] }));
  const j = composeJournee(s, { now, period: "today" });
  expect(j.title?.widget).toBe("a");
  expect(j.summary).toEqual([{ text: "b", widget: "b" }, { text: "c", widget: "c" }]);
});

test("tomorrow uses the next day's verdict, falls back to figures when none", () => {
  const peche = src("peche", {
    verdicts: [{ day: "2026-11-28", text: "Aujourd'hui.", ton: "bon" }, { day: "2026-11-29", text: "Demain.", ton: "bon" }],
  });
  const meteo = src("meteo", {
    figures: [
      { day: null, value: "12", unit: "°", label: "maintenant" },
      { day: "2026-11-28", value: "14", unit: "°", label: "max" },
      { day: "2026-11-29", value: "9", unit: "°", label: "max" },
    ],
  });
  const j = composeJournee([peche, meteo], { now, period: "tomorrow" });
  expect(j.range).toEqual({ from: "2026-11-29", to: "2026-11-29" });
  expect(j.title).toEqual({ text: "Demain.", ton: "bon", widget: "peche" });
  expect(j.figures).toEqual([{ value: "9", unit: "°", label: "max", widget: "meteo" }]);

  const bare = composeJournee([meteo], { now, period: "tomorrow" });
  expect(bare.title).toBeNull();
  expect(bare.figures).toEqual([{ value: "9", unit: "°", label: "max", widget: "meteo" }]);
  // Undated figures hold for today only.
  expect(composeJournee([meteo], { now, period: "today" }).figures.map((f) => f.value)).toEqual(["12", "14"]);
});

test("week: 7 days from today, one column each, verdict per day, missing lists sources without data that day", () => {
  const j = composeJournee(
    [
      src("peche", {
        verdicts: [
          { day: "2026-11-28", text: "Oui.", ton: "bon" },
          { day: "2026-11-29", text: "Non.", ton: "mauvais" },
          { day: "2026-11-30", text: "Oui.", ton: "bon" },
        ],
      }),
      src("rugby", { moments: [{ start: at("2026-12-05T21:10:00"), allDay: false, title: "France – Afrique du Sud" }] }),
      src("lecture", { reads: [{ title: "Article", link: "https://example.com/a" }] }),
    ],
    { now, period: "week" },
  );
  expect(j.range).toEqual({ from: "2026-11-28", to: "2026-12-04" });
  expect(j.days.map((d) => d.day)).toEqual(["2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  expect(j.days[1]!.verdict).toEqual({ text: "Non.", ton: "mauvais", widget: "peche" });
  expect(j.days[3]!.verdict).toBeUndefined();
  // Peche's verdicts stop on the 30th; rugby's match on the 5th covers the week; reads are never dated data.
  expect(j.days[0]!.missing).toEqual([]);
  expect(j.days[3]!.missing).toEqual(["Peche"]);
  // The match on the 5th is after the week: « Plus tard ».
  expect(j.later).toEqual([{ day: "2026-12-05", text: "France – Afrique du Sud", widget: "rugby" }]);
  expect(j.moments).toEqual([]);
  expect(j.curve).toBeNull();

  const inWeek = composeJournee([src("rugby", { moments: [{ start: at("2026-12-02T21:10:00"), allDay: false, title: "Match" }] })], { now, period: "week" });
  expect(inWeek.days[4]!.moments).toEqual([{ start: at("2026-12-02T21:10:00"), allDay: false, title: "Match", widget: "rugby" }]);
  expect(inWeek.later).toEqual([]);
});

test("week missing: only on days after the last day a source's dated data reaches", () => {
  const j = composeJournee(
    [
      // Matches up to 6 December: a day without a match inside that range is just a day without events.
      src("matchs", { moments: [{ start: at("2026-11-28T21:00:00"), allDay: false, title: "A" }, { start: at("2026-12-06T21:00:00"), allDay: false, title: "B" }] }),
      // Weather up to Wednesday 2 December.
      src("meteo", { figures: [{ day: "2026-11-28", value: "11", label: "max" }, { day: "2026-12-02", value: "9", label: "max" }], curve: [{ at: at("2026-11-29T09:00:00"), value: 5 }] }),
      // No dated data at all: never missing.
      src("actus", { reads: [{ title: "x", link: "https://example.com/x" }], figures: [{ day: null, value: "3", label: "non lus" }] }),
    ],
    { now, period: "week" },
  );
  expect(j.days.map((d) => d.missing)).toEqual([[], [], [], [], [], ["Meteo"], ["Meteo"]]);
});

test("week column head: at most two dated figures, from one source: a curve's source first, then home order", () => {
  const j = composeJournee(
    [
      src("peche", { figures: [{ day: "2026-11-29", value: "76", label: "Score" }] }),
      src("meteo", {
        figures: [
          { day: null, value: "12", unit: "°", label: "maintenant" },
          { day: "2026-11-28", value: "14", unit: "°", label: "max" },
          { day: "2026-11-28", value: "6", unit: "°", label: "min" },
          { day: "2026-11-28", value: "30", unit: " km/h", label: "vent" },
        ],
      }),
    ],
    { now, period: "week" },
  );
  expect(j.days[0]!.figures).toEqual([
    { value: "14", unit: "°", label: "max", widget: "meteo" },
    { value: "6", unit: "°", label: "min", widget: "meteo" },
  ]);
  // Peche comes first in order and has a figure on the 29th: only its figure shows there.
  expect(j.days[1]!.figures).toEqual([{ value: "76", label: "Score", widget: "peche" }]);
  // A source with a curve (the weather, in practice) comes before home order, on every day it has dated figures.
  const curved = composeJournee(
    [
      src("peche", { figures: [{ day: "2026-11-28", value: "76", label: "Score" }] }),
      src("meteo", { figures: [{ day: "2026-11-28", value: "14", unit: "°", label: "max" }], curve: [{ at: at("2026-11-28T09:00:00"), value: 8 }] }),
    ],
    { now, period: "week" },
  );
  expect(curved.days[0]!.figures).toEqual([{ value: "14", unit: "°", label: "max", widget: "meteo" }]);
});

test("week title is null (the UI builds it), best day when a dated verdict exists", () => {
  const j = composeJournee(
    [
      src("peche", { verdicts: [{ day: "2026-11-29", text: "Oui.", ton: "bon" }, { day: "2026-11-30", text: "Oui.", ton: "bon" }] }),
      src("surf", { verdicts: [{ day: "2026-11-30", text: "Bon.", ton: "bon" }, { day: "2026-11-28", text: "Plat.", ton: "mauvais" }] }),
    ],
    { now, period: "week" },
  );
  expect(j.title).toBeNull();
  expect(j.bestDay).toEqual({ day: "2026-11-30", widget: "peche", name: "Peche" });

  // Tie on count: the earliest day.
  const tie = composeJournee([src("peche", { verdicts: [{ day: "2026-12-01", text: "Oui.", ton: "bon" }, { day: "2026-11-29", text: "Oui.", ton: "bon" }] })], { now, period: "week" });
  expect(tie.bestDay?.day).toBe("2026-11-29");

  const none = composeJournee([src("peche", { verdicts: [{ day: "2026-11-29", text: "Non.", ton: "mauvais" }] })], { now, period: "week" });
  expect(none.title).toBeNull();
  expect(none.bestDay).toBeNull();
});

test("later starts after the period end and stops at 30 days", () => {
  const s = [
    src("sorties", {
      later: [
        { day: "2026-11-28", text: "Aujourd'hui" },
        { day: "2026-11-29", text: "Demain" },
        { day: "2026-12-08", text: "Firefox 162", link: "https://example.com/ff" },
        { day: "2026-12-28", text: "Dans 30 jours" },
        { day: "2026-12-29", text: "Dans 31 jours" },
      ],
    }),
  ];
  const t = (period: "today" | "tomorrow" | "week") => composeJournee(s, { now, period }).later.map((l) => l.text);
  expect(t("today")).toEqual(["Demain", "Firefox 162", "Dans 30 jours"]);
  expect(t("tomorrow")).toEqual(["Firefox 162", "Dans 30 jours"]);
  expect(t("week")).toEqual(["Firefox 162", "Dans 30 jours"]);
});

test("plus_tard items inside the shown period become that day's notes, with their links", () => {
  const s = [src("sorties", { later: [{ day: "2026-11-28", text: "Aujourd'hui", link: "https://example.com/t" }, { day: "2026-11-30", text: "Lundi" }] })];
  const today = composeJournee(s, { now, period: "today" });
  expect(today.notes).toEqual([{ text: "Aujourd'hui", link: "https://example.com/t", widget: "sorties" }]);
  expect(today.links).toEqual(["https://example.com/t"]);
  expect(today.later.map((l) => l.text)).toEqual(["Lundi"]);
  const week = composeJournee(s, { now, period: "week" });
  expect(week.notes).toEqual([]);
  expect(week.days[0]!.notes).toEqual([{ text: "Aujourd'hui", link: "https://example.com/t", widget: "sorties" }]);
  expect(week.days[2]!.notes).toEqual([{ text: "Lundi", widget: "sorties" }]);
  expect(week.later).toEqual([]);
  expect(week.links).toEqual(["https://example.com/t"]);
});

test("moments are by start; a span from the day before that reaches 06:00 belongs to the day", () => {
  const j = composeJournee(
    [
      src("agenda", {
        moments: [
          { start: at("2026-11-28T05:30:00"), allDay: false, title: "Tôt" },
          { start: at("2026-11-28T09:00:00"), end: at("2026-11-28T11:00:00"), allDay: false, title: "Réunion" },
          { start: at("2026-11-28T11:00:00"), end: at("2026-11-28T12:00:00"), allDay: false, title: "Après" },
          { start: at("2026-11-29T09:00:00"), allDay: false, title: "Demain" },
        ],
      }),
      src("peche", { moments: [{ start: at("2026-11-28T10:00:00"), end: at("2026-11-28T10:30:00"), allDay: false, title: "Marée" }] }),
      src("nuit", { moments: [{ start: at("2026-11-27T22:00:00"), end: at("2026-11-28T07:00:00"), allDay: false, title: "Veille" }] }),
    ],
    { now, period: "today" },
  );
  expect(j.moments.map((m) => m.title)).toEqual(["Veille", "Tôt", "Réunion", "Marée", "Après"]);
  expect(j.later.map((l) => l.text)).toEqual(["Demain"]);
});

test("one curve only (first source by order)", () => {
  const meteo = { ...src("meteo", { curve: [{ at: at("2026-11-28T09:00:00"), value: 8 }, { at: at("2026-11-29T09:00:00"), value: 3 }], unit: "°" }), order: 2 };
  const vent = { ...src("vent", { curve: [{ at: at("2026-11-28T09:00:00"), value: 20 }] }), order: 1 };
  expect(composeJournee([meteo, vent], { now, period: "today" }).curve).toEqual({ points: [{ at: at("2026-11-28T09:00:00"), value: 20 }], widget: "vent" });
  expect(composeJournee([meteo, vent], { now, period: "tomorrow" }).curve).toEqual({ points: [{ at: at("2026-11-29T09:00:00"), value: 3 }], unit: "°", widget: "meteo" });
});

test("empty without sources, quiet when sources show nothing for the period", () => {
  const none = composeJournee([], { now, period: "today" });
  expect([none.empty, none.quiet]).toEqual([true, false]);
  const bare = composeJournee([src("a", {})], { now, period: "week" });
  expect([bare.empty, bare.quiet]).toEqual([false, true]);
  const s = [src("a", { verdicts: [{ day: "2026-11-28", text: "Oui.", ton: "bon" }] })];
  const tomorrow = composeJournee(s, { now, period: "tomorrow" });
  expect([tomorrow.empty, tomorrow.quiet]).toEqual([false, true]);
  expect(composeJournee(s, { now, period: "today" }).quiet).toBe(false);
  expect(composeJournee(s, { now, period: "week" }).quiet).toBe(false);
  expect(composeJournee([src("a", { reads: [{ title: "x", link: "https://example.com/x" }] })], { now, period: "today" }).quiet).toBe(false);
  // Only invalid resume.json files: not empty (the agent has added something), quiet.
  const invalid = composeJournee([], { now, period: "today", declared: 1 });
  expect([invalid.empty, invalid.quiet]).toEqual([false, true]);
});

test("links lists exactly the links the tile opens: moments open their widget's detail", () => {
  const s = [
    src("agenda", {
      moments: [
        { start: at("2026-11-28T09:00:00"), allDay: false, title: "Ici", link: "https://example.com/today" },
        { start: at("2026-11-29T09:00:00"), allDay: false, title: "Demain", link: "https://example.com/tomorrow" },
        { start: at("2027-02-01T09:00:00"), allDay: false, title: "Loin", link: "https://example.com/far" },
      ],
      reads: [
        { title: "Toujours", link: "https://example.com/read" },
        { title: "Daté hier", link: "https://example.com/old", day: "2026-11-27" },
      ],
      later: [{ day: "2026-11-27", text: "Passé", link: "https://example.com/past" }],
    }),
  ];
  expect(composeJournee(s, { now, period: "today" }).links.sort()).toEqual(["https://example.com/read", "https://example.com/tomorrow"]);
  expect(composeJournee(s, { now, period: "tomorrow" }).links.sort()).toEqual(["https://example.com/read"]);
});

test("reads keep their site as source and name their widget; verdictWidgets lists every widget with a verdict this week", () => {
  const s = [
    src("tard", { verdicts: [{ day: "2026-12-04", text: "Vendredi.", ton: "bon" }] }),
    src("loin", { verdicts: [{ day: "2026-12-05", text: "Hors semaine.", ton: "bon" }] }),
    src("actus", { reads: [{ title: "A", source: "next.ink", link: "https://example.com/a" }] }),
    src("auj", { verdicts: [{ day: "2026-11-28", text: "Oui.", ton: "neutre" }] }),
  ];
  const j = composeJournee(s, { now, period: "today" });
  expect(j.reads).toEqual([{ title: "A", source: "next.ink", link: "https://example.com/a", widget: "actus" }]);
  expect(j.verdictWidgets).toEqual(["tard", "auj"]);
  expect(composeJournee(s, { now, period: "week" }).verdictWidgets).toEqual(["tard", "auj"]);
});

test("a moment's visio is a link the tile opens, only for the shown period", () => {
  const s = [src("agenda", { moments: [
    { start: at("2026-11-28T09:00:00"), allDay: false, title: "Ici", visio: "https://meet.google.com/aaa-bbbb-ccc" },
    { start: at("2026-11-29T09:00:00"), allDay: false, title: "Demain", visio: "https://meet.google.com/ddd-eeee-fff" },
  ] })];
  expect(composeJournee(s, { now, period: "today" }).links).toEqual(["https://meet.google.com/aaa-bbbb-ccc"]);
  expect(composeJournee(s, { now, period: "tomorrow" }).links).toEqual(["https://meet.google.com/ddd-eeee-fff"]);
});
