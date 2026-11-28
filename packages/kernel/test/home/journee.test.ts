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
  expect(j.title).toEqual({ text: "Plat.", ton: "mauvais", source: "surf" });
  expect(j.summary.map((s) => s.source)).toEqual(["peche", "velo"]);

  const tie = composeJournee(
    [
      src("b", { verdicts: [{ day: "2026-11-28", text: "B.", ton: "bon" }] }),
      src("a", { verdicts: [{ day: "2026-11-28", text: "A.", ton: "bon" }] }),
    ],
    { now, period: "today" },
  );
  expect(tie.title?.source).toBe("b");
});

test("pinned source wins the title when it has a verdict for the period", () => {
  const s = [
    src("peche", { verdicts: [{ day: "2026-11-28", text: "Ça mord.", ton: "bon" }] }),
    src("meteo", { verdicts: [{ day: "2026-11-28", text: "Doux.", ton: "neutre" }, { day: "2026-11-29", text: "Pluie.", ton: "neutre" }] }),
    src("agenda", {}),
  ];
  expect(composeJournee(s, { now, period: "today", pinned: "meteo" }).title?.source).toBe("meteo");
  // A pinned source without a verdict for the period leaves the rule alone.
  expect(composeJournee(s, { now, period: "today", pinned: "agenda" }).title?.source).toBe("peche");
});

test("losing verdicts go to summary, at most 2", () => {
  const s = ["a", "b", "c", "d"].map((id) => src(id, { verdicts: [{ day: "2026-11-28", text: id, ton: "neutre" }] }));
  const j = composeJournee(s, { now, period: "today" });
  expect(j.title?.source).toBe("a");
  expect(j.summary).toEqual([{ text: "b", source: "b" }, { text: "c", source: "c" }]);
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
  expect(j.title).toEqual({ text: "Demain.", ton: "bon", source: "peche" });
  expect(j.figures).toEqual([{ value: "9", unit: "°", label: "max", source: "meteo" }]);

  const bare = composeJournee([meteo], { now, period: "tomorrow" });
  expect(bare.title).toBeNull();
  expect(bare.figures).toEqual([{ value: "9", unit: "°", label: "max", source: "meteo" }]);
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
  expect(j.days[1]!.verdict).toEqual({ text: "Non.", ton: "mauvais", source: "peche" });
  expect(j.days[3]!.verdict).toBeUndefined();
  // Reads do not depend on the day, so a reads-only source is never « missing ».
  expect(j.days[0]!.missing).toEqual(["Rugby"]);
  expect(j.days[3]!.missing).toEqual(["Peche", "Rugby"]);
  // The match on the 5th is after the week: « Plus tard ».
  expect(j.later).toEqual([{ day: "2026-12-05", text: "France – Afrique du Sud", source: "rugby" }]);
  expect(j.moments).toEqual([]);
  expect(j.curve).toBeNull();

  const inWeek = composeJournee([src("rugby", { moments: [{ start: at("2026-12-02T21:10:00"), allDay: false, title: "Match" }] })], { now, period: "week" });
  expect(inWeek.days[4]!.moments).toEqual([{ start: at("2026-12-02T21:10:00"), allDay: false, title: "Match", source: "rugby" }]);
  expect(inWeek.later).toEqual([]);
});

test("week title is « Votre semaine » + best day when a dated verdict exists", () => {
  const j = composeJournee(
    [
      src("peche", { verdicts: [{ day: "2026-11-29", text: "Oui.", ton: "bon" }, { day: "2026-11-30", text: "Oui.", ton: "bon" }] }),
      src("surf", { verdicts: [{ day: "2026-11-30", text: "Bon.", ton: "bon" }, { day: "2026-11-28", text: "Plat.", ton: "mauvais" }] }),
    ],
    { now, period: "week" },
  );
  expect(j.title?.text).toBe("Votre semaine");
  expect(j.bestDay).toEqual({ day: "2026-11-30", source: "peche", name: "Peche" });

  // Tie on count: the earliest day.
  const tie = composeJournee([src("peche", { verdicts: [{ day: "2026-12-01", text: "Oui.", ton: "bon" }, { day: "2026-11-29", text: "Oui.", ton: "bon" }] })], { now, period: "week" });
  expect(tie.bestDay?.day).toBe("2026-11-29");

  const none = composeJournee([src("peche", { verdicts: [{ day: "2026-11-29", text: "Non.", ton: "mauvais" }] })], { now, period: "week" });
  expect(none.title?.text).toBe("Votre semaine");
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

test("overlapping moments get different lanes", () => {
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
  expect(j.moments.map((m) => [m.title, m.lane])).toEqual([["Veille", 0], ["Tôt", 1], ["Réunion", 0], ["Marée", 1], ["Après", 0]]);
  expect(j.later.map((l) => l.text)).toEqual(["Demain"]);
});

test("one curve only (first source by order)", () => {
  const meteo = { ...src("meteo", { curve: [{ at: at("2026-11-28T09:00:00"), value: 8 }, { at: at("2026-11-29T09:00:00"), value: 3 }], unit: "°" }), order: 2 };
  const vent = { ...src("vent", { curve: [{ at: at("2026-11-28T09:00:00"), value: 20 }] }), order: 1 };
  expect(composeJournee([meteo, vent], { now, period: "today" }).curve).toEqual({ points: [{ at: at("2026-11-28T09:00:00"), value: 20 }], source: "vent" });
  expect(composeJournee([meteo, vent], { now, period: "tomorrow" }).curve).toEqual({ points: [{ at: at("2026-11-29T09:00:00"), value: 3 }], unit: "°", source: "meteo" });
});

test("empty when no source has items", () => {
  expect(composeJournee([], { now, period: "today" }).empty).toBe(true);
  expect(composeJournee([src("a", {})], { now, period: "week" }).empty).toBe(true);
  expect(composeJournee([src("a", { reads: [{ title: "x", link: "https://example.com/x" }] })], { now, period: "today" }).empty).toBe(false);
});

test("links lists exactly the links rendered", () => {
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
  expect(composeJournee(s, { now, period: "today" }).links.sort()).toEqual(["https://example.com/read", "https://example.com/today", "https://example.com/tomorrow"]);
  expect(composeJournee(s, { now, period: "tomorrow" }).links.sort()).toEqual(["https://example.com/read", "https://example.com/tomorrow"]);
});
