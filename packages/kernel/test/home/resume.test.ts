process.env.TZ = "Europe/Paris";

import { expect, test } from "vitest";
import { CLOSED_SET_ERROR, RESUME_MAX_BYTES, Resume, closedSetErrors, parseResume, parseWhen, resolveResume, type ResumeItems } from "../../src/home/resume.js";

const now = new Date("2026-11-28T07:40:00"); // local, Europe/Paris
const o = { now: now };

const jours = [
  { date: "2026-11-28", reponse: "Oui", spot: "Arcachon", debut: "08:00", fin: "10:00", note: "Bonnes" },
  { date: "2026-11-29", reponse: "Non", spot: "Lacanau", debut: "", fin: "", note: "À éviter" },
  { date: "2026-11-30", reponse: "Oui", spot: "Cap Ferret", debut: "07:30", fin: "09:00", note: "Moyennes" },
];
const data = { jours: jours };

const fishing = {
  elements: "jours",
  date: "date",
  phrase: "Ça mord à {spot}, entre {debut} et {fin}.",
  trous: { spot: "spot", debut: "debut", fin: "fin" },
  si: { champ: "reponse", egal: "Oui" },
  ton: { champ: "note", table: { Bonnes: "bon", "À éviter": "mauvais" } },
};

function items(resume: unknown, d: unknown = data): ResumeItems {
  const r = resolveResume(Resume.parse(resume), d, o);
  if ("errors" in r) throw new Error(r.errors.join("; "));
  return r;
}

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("verdict shows the sentence when si holds", () => {
  const v = items({ verdict: fishing }).verdicts;
  expect(v[0]).toEqual({ day: "2026-11-28", text: "Ça mord à Arcachon, entre 8h et 10h.", ton: "bon" });
  expect(v.map((x) => x.day)).toEqual(["2026-11-28", "2026-11-30"]);
  expect(v[1]!.text).toBe("Ça mord à Cap Ferret, entre 7h30 et 9h.");
});

test("an English UI writes the verdict's times its own way", () => {
  const r = resolveResume(Resume.parse({ verdict: fishing }), data, { ...o, locale: "en" });
  if ("errors" in r) throw new Error(r.errors.join("; "));
  expect(r.verdicts[1]!.text).toBe("Ça mord à Cap Ferret, entre 7:30 AM et 9 AM.");
});

test("verdict uses sinon when si is false and nothing when sinon is absent", () => {
  expect(items({ verdict: fishing }).verdicts.some((v) => v.day === "2026-11-29")).toBe(false);
  const v = items({ verdict: { ...fishing, sinon: "Ça ne mord pas à {spot}." } }).verdicts;
  expect(v.find((x) => x.day === "2026-11-29")).toEqual({ day: "2026-11-29", text: "Ça ne mord pas à Lacanau.", ton: "mauvais" });
  // `egal` as a list of values
  const any = items({ verdict: { ...fishing, si: { champ: "reponse", egal: ["Oui", "Non"] } } }).verdicts;
  expect(any.map((x) => x.day)).toEqual(["2026-11-28", "2026-11-30"]); // 29 has empty holes
});

test("verdict without date: a single object or the first element, for today", () => {
  const one = items({ verdict: { ...fishing, elements: "jours.2", date: undefined } }).verdicts;
  expect(one).toEqual([{ day: "2026-11-28", text: "Ça mord à Cap Ferret, entre 7h30 et 9h.", ton: "neutre" }]);
  const first = items({ verdict: { ...fishing, date: undefined } }).verdicts;
  expect(first.map((x) => x.text)).toEqual(["Ça mord à Arcachon, entre 8h et 10h."]);
});

test("verdict is dropped when a hole is empty or missing", () => {
  const d = { jours: [{ ...jours[0]!, spot: "" }, { ...jours[2]!, fin: undefined }] };
  const r = items({ verdict: fishing }, d);
  expect(r.verdicts).toEqual([]);
  expect(r.dropped.verdict).toBe(2);
});

test("ton comes from the table, unknown value is neutre", () => {
  const v = items({ verdict: { ...fishing, sinon: "Non." } }).verdicts;
  expect(v.map((x) => x.ton)).toEqual(["bon", "mauvais", "neutre"]);
  expect(items({ verdict: { ...fishing, ton: "mauvais" } }).verdicts[0]!.ton).toBe("mauvais");
});

test("closedSetErrors: a verdict without si on a closed-set field of the example is refused, never at render time", () => {
  const bare = Resume.parse({ verdict: { elements: "jours", date: "date", phrase: "Pêche : {r}", trous: { r: "reponse" } } });
  expect(closedSetErrors(bare, data)).toEqual([CLOSED_SET_ERROR]); // Oui / Non / Oui
  // A single object is never refused; free text that does not repeat is not closed.
  expect(closedSetErrors({ verdict: { ...bare.verdict!, elements: "jour", date: undefined } }, { jour: { reponse: "Oui" } })).toEqual([]);
  const events = { ev: [{ titre: "Match" }, { titre: "Concert" }, { titre: "Sortie" }] };
  expect(closedSetErrors(Resume.parse({ verdict: { elements: "ev", phrase: "Prochain : {t}", trous: { t: "titre" } } }), events)).toEqual([]);
  expect(CLOSED_SET_ERROR).toBe("verdict sans condition sur un champ à valeurs fermées");
  // With si, or on a time field, or a missing path: nothing.
  expect(closedSetErrors(Resume.parse({ verdict: fishing }), data)).toEqual([]);
  expect(closedSetErrors(Resume.parse({ verdict: { elements: "jours", phrase: "Dès {d}", trous: { d: "debut" } } }), data)).toEqual([]);
  expect(closedSetErrors(bare, {})).toEqual([]);
  // Render with live data that repeats never drops the widget.
  const live = resolveResume(bare, data, o);
  expect("errors" in live).toBe(false);
  if (!("errors" in live)) expect(live.verdicts.map((x) => x.text)).toEqual(["Pêche : Oui", "Pêche : Non", "Pêche : Oui"]);
});

test("a held si with an empty hole drops the verdict, sinon is only for a false si", () => {
  const d = { jours: [{ ...jours[0]!, spot: "" }, jours[1]!] };
  const r = items({ verdict: { ...fishing, sinon: "Ça ne mord pas à {spot}." } }, d);
  expect(r.verdicts).toEqual([{ day: "2026-11-29", text: "Ça ne mord pas à Lacanau.", ton: "mauvais" }]);
  expect(r.dropped.verdict).toBe(1);
});

test("a si whose field is missing, null or empty drops the verdict, never sinon", () => {
  const withSinon = { ...fishing, sinon: "Pas de pêche à {spot}." };
  const d = { jours: [{ date: "2026-11-28", spot: "Arcachon" }, { date: "2026-11-29", spot: "Lacanau", reponse: null }, { date: "2026-11-30", spot: "Cap Ferret", reponse: "" }] };
  const r = items({ verdict: withSinon }, d);
  expect(r.verdicts).toEqual([]);
  expect(r.dropped.verdict).toBe(3);
  // A null list (read as one null element) is dropped as well.
  const n = items({ verdict: { ...withSinon, date: undefined } }, { jours: null });
  expect([n.verdicts, n.dropped.verdict]).toEqual([[], 1]);
});

test("si.egal matches booleans as true/false", () => {
  const d = { jours: [{ date: "2026-11-28", ok: true, spot: "Arcachon" }, { date: "2026-11-29", ok: false, spot: "Lacanau" }] };
  const v = items({ verdict: { elements: "jours", date: "date", phrase: "À {s}", trous: { s: "spot" }, si: { champ: "ok", egal: "true" } } }, d).verdicts;
  expect(v.map((x) => x.text)).toEqual(["À Arcachon"]);
});

test("an empty undated figure is dropped, the rest of the widget stays", () => {
  const r = items(
    { chiffres: [{ valeur: "m.max", libelle: "max" }], moments: { elements: "agenda", debut: "t", titre: "n" } },
    { m: { max: null }, agenda: [{ t: "08:00", n: "A" }] },
  );
  expect(r.figures).toEqual([]);
  expect(r.dropped.chiffres).toBe(1);
  expect(r.moments.map((x) => x.title)).toEqual(["A"]);
});

test("a null list drops its case and keeps the others; an absent path is still an error", () => {
  const r = items({ verdict: fishing, moments: { elements: "agenda", debut: "t", titre: "n" } }, { jours: null, agenda: [{ t: "08:00", n: "A" }] });
  expect(r.verdicts).toEqual([]);
  expect(r.moments.map((x) => x.title)).toEqual(["A"]);
  const l = items({ moments: { elements: "agenda", debut: "t", titre: "n" }, a_lire: { elements: "arts", titre: "t", lien: "u" } }, { agenda: null, arts: [] });
  expect(l.dropped.moments).toBe(1);
  expect(resolveResume(Resume.parse({ moments: { elements: "agenda", debut: "t", titre: "n" } }), {}, o)).toEqual({ errors: ["moments : chemin absent : agenda"] });
});

test("time formatting is for verdict holes only: a title « 2:30 » stays « 2:30 »", () => {
  const r = items({ moments: { elements: "agenda", debut: "t", titre: "n" } }, { agenda: [{ t: "08:00", n: "2:30" }] });
  expect(r.moments[0]!.title).toBe("2:30");
});

test("chiffres.valeur is capped in length", () => {
  expect(Resume.safeParse({ chiffres: [{ valeur: "a".repeat(301), libelle: "x" }] }).success).toBe(false);
});

test("moments: HH:MM is today, ISO with offset lands on the local day, 23:30 stays on its day, fin makes a span", () => {
  const d = {
    agenda: [
      { t: "08:00", f: "10:00", n: "Pêche", lieu: "Arcachon" },
      { t: "2026-11-28T23:30:00Z", n: "Décalé" }, // 00:30 in Paris on the 29th
      { t: "23:30", n: "Tard" },
      { t: "2026-11-30", n: "Journée" },
    ],
  };
  // Sorted by start.
  const m = items({ moments: { elements: "agenda", debut: "t", fin: "f", titre: "n", sous_titre: "lieu" } }, d).moments;
  expect(m.map((x) => [x.title, day(x.start), x.start.getHours(), x.allDay])).toEqual([
    ["Pêche", "2026-11-28", 8, false],
    ["Tard", "2026-11-28", 23, false],
    ["Décalé", "2026-11-29", 0, false],
    ["Journée", "2026-11-30", 0, true],
  ]);
  expect(m[0]!.end!.getHours()).toBe(10);
  expect(m[0]!.subtitle).toBe("Arcachon");
  expect(m[1]!.end).toBeUndefined();
});

test("parseWhen reads ISO, YYYY-MM-DD and HH:MM, nothing else", () => {
  expect(parseWhen("09:15", now)!.at).toEqual(new Date("2026-11-28T09:15:00"));
  expect(parseWhen("2026-12-05", now)).toEqual({ at: new Date("2026-12-05T00:00:00"), allDay: true });
  expect(parseWhen("2026-12-05T18:00", now)!.at.getHours()).toBe(18);
  for (const bad of ["25:00", "2026-02-30", "demain", "", 1764316800000, null]) expect(parseWhen(bad, now)).toBeNull();
});

test("items whose time cannot be read are dropped and counted", () => {
  const d = { agenda: [{ t: "08:00", n: "A" }, { t: "bientôt", n: "B" }, { n: "C" }] };
  const r = items({ moments: { elements: "agenda", debut: "t", titre: "n" } }, d);
  expect(r.moments.map((x) => x.title)).toEqual(["A"]);
  expect(r.dropped.moments).toBe(2);
});

test("links: only values that are strings in the data and http(s); javascript: dropped", () => {
  const d = {
    articles: [
      { t: "Un", u: "https://exemple.fr/un", s: "Le Monde" },
      { t: "Deux", u: "javascript:alert(1)" },
      { t: "Trois", u: { href: "https://exemple.fr/trois" } },
      { t: "Quatre", u: "http://localhost/x" },
      { t: "Cinq", u: "http://exemple.fr/cinq" },
    ],
  };
  const r = items({ a_lire: { elements: "articles", titre: "t", source: "s", lien: "u" } }, d);
  expect(r.reads).toEqual([
    { title: "Un", source: "Le Monde", link: "https://exemple.fr/un" },
    { title: "Cinq", link: "http://exemple.fr/cinq" },
  ]);
  expect(r.dropped.a_lire).toBe(3);
  const m = items({ moments: { elements: "agenda", debut: "t", titre: "n", lien: "u" } }, { agenda: [{ t: "08:00", n: "A", u: "javascript:x" }] });
  expect(m.moments[0]!.link).toBeUndefined();
});

test("image fields are never emitted", () => {
  const d = { ...data, articles: [{ t: "Un", u: "https://exemple.fr/un", image: "https://exemple.fr/i.png" }] };
  const r = resolveResume(
    Resume.parse({ verdict: fishing, a_lire: { elements: "articles", titre: "t", lien: "u" } }),
    d,
    o,
  );
  expect(JSON.stringify(r)).not.toMatch(/image|i\.png/);
  expect(Object.keys(r).sort()).toEqual(["curve", "dropped", "figures", "later", "moments", "reads", "verdicts"]);
});

test("chiffres, courbe and plus_tard", () => {
  const d = {
    meteo: { max: 14, min: 6 },
    jours: [{ d: "2026-11-28", max: 14 }, { d: "2026-11-29", max: 12 }, { d: "?", max: 1 }],
    heures: [{ h: "10:00", t: 9 }, { h: "08:00", t: "7.5" }, { h: "09:00", t: "froid" }],
    sorties: [{ d: "2026-12-08", v: "162", u: "https://mozilla.org/162" }],
  };
  const r = items(
    {
      chiffres: [
        { valeur: "meteo.max", unite: "°", libelle: "max" },
        { valeur: "max", elements: "jours", date: "d", libelle: "max du jour" },
      ],
      courbe: { points: "heures", quand: "h", valeur: "t", unite: "°" },
      plus_tard: { elements: "sorties", date: "d", texte: "Firefox {v} sort", lien: "u" },
    },
    d,
  );
  expect(r.figures).toEqual([
    { day: null, value: "14", unit: "°", label: "max" },
    { day: "2026-11-28", value: "14", label: "max du jour" },
    { day: "2026-11-29", value: "12", label: "max du jour" },
  ]);
  expect(r.dropped.chiffres).toBe(1);
  expect(r.curve.map((p) => [p.at.getHours(), p.value])).toEqual([[8, 7.5], [10, 9]]);
  expect(r.unit).toBe("°");
  expect(r.dropped.courbe).toBe(1);
  expect(r.later).toEqual([{ day: "2026-12-08", text: "Firefox 162 sort", link: "https://mozilla.org/162" }]);
});

test("schema refuses: unknown case, phrase hole not declared in trous, more than 3 chiffres, file over RESUME_MAX_BYTES", () => {
  expect(Resume.safeParse({ meteo: {} }).success).toBe(false);
  expect(Resume.safeParse({ verdict: { ...fishing, phrase: "À {lieu}" } }).success).toBe(false);
  expect(Resume.safeParse({ verdict: { ...fishing, sinon: "Pas à {lieu}" } }).success).toBe(false);
  const c = { valeur: "meteo.max", libelle: "max" };
  expect(Resume.safeParse({ chiffres: [c, c, c] }).success).toBe(true);
  expect(Resume.safeParse({ chiffres: [c, c, c, c] }).success).toBe(false);
  expect(Resume.safeParse({ moments: { elements: "agenda(", debut: "t", titre: "n" } }).success).toBe(false);
  expect(parseResume(JSON.stringify({ verdict: fishing }))).toMatchObject({ verdict: { phrase: fishing.phrase } });
  const big = parseResume(JSON.stringify({ verdict: { ...fishing, x: "a".repeat(RESUME_MAX_BYTES) } }));
  expect(big).toEqual({ errors: [`resume.json trop grand (plus de ${RESUME_MAX_BYTES} octets)`] });
  expect("errors" in parseResume("{")).toBe(true);
});

test("missing path reports chemin absent as an error", () => {
  const r = resolveResume(Resume.parse({ verdict: { ...fishing, elements: "jour" } }), data, o);
  expect(r).toEqual({ errors: ["verdict : chemin absent : jour"] });
});

test("a hole named after an Object.prototype key reads the element's own field, never the prototype", () => {
  const r = items(
    { plus_tard: { elements: "l", date: "d", texte: "{constructor} {toString}" } },
    { l: [{ d: "2026-11-29", constructor: "A", toString: "B" }, { d: "2026-11-29" }] },
  );
  expect(r.later.map((l) => l.text)).toEqual(["A B"]);
  expect(r.dropped.plus_tard).toBe(1);
});

test("resume: moments.visio resolves and appears in journee.links", async () => {
  const { composeJournee } = await import("../../src/home/journee.js");
  const r = items(
    { moments: { elements: "events", debut: "start", titre: "title", lien: "link", visio: "visio.url" } },
    { events: [
      { start: "2026-11-28T09:30:00+01:00", title: "Point", link: null, visio: { service: "meet", url: "https://meet.google.com/abc-defg-hij" } },
      { start: "2026-11-28T12:00:00+01:00", title: "Déjeuner", link: null, visio: null },
    ] },
  );
  expect(r.moments.map((m) => m.visio)).toEqual(["https://meet.google.com/abc-defg-hij", undefined]);
  expect(r.dropped.moments).toBeUndefined();
  const j = composeJournee([{ id: "agenda", name: "Agenda", order: 0, items: r }], { now, period: "today" });
  expect(j.moments[0]!.visio).toBe("https://meet.google.com/abc-defg-hij");
  expect(j.links).toEqual(["https://meet.google.com/abc-defg-hij"]);
});

test("resume: a non-https visio is dropped and counted", () => {
  const r = items(
    { moments: { elements: "events", debut: "start", titre: "title", visio: "visio" } },
    { events: [
      { start: "2026-11-28T09:30:00", title: "http", visio: "http://meet.example.com/x" },
      { start: "2026-11-28T10:30:00", title: "js", visio: "javascript:alert(1)" },
    ] },
  );
  expect(r.moments.map((m) => [m.title, m.visio])).toEqual([["http", undefined], ["js", undefined]]);
  expect(r.dropped.moments).toBe(2);
});

test("the shipped meteo-ressac and flux summaries resolve", async () => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { DEFAULT_TEMPLATES } = await import("../../src/workspace/initialize.js");
  const meteo = {
    city: "Bordeaux",
    current: { temperature: 7, code: 3 },
    hours: [{ at: "2026-12-01T08:00+01:00", temperature: 5, code: 3 }, { at: "2026-12-01T09:00+01:00", temperature: 6, code: 3 }, { at: "2026-12-01T10:00+01:00", temperature: 7, code: 2 }],
    days: [{ date: "2026-12-01", min: 4, max: 11, code: 3 }, { date: "2026-12-02", min: 3, max: 9, code: 61 }],
  };
  const articles = Array.from({ length: 7 }, (_, i) => ({ title: `Titre ${i}`, link: `https://a.test/${i}`, source: "A", date: null, feed: "https://a.test/feed" }));
  for (const [lang, label] of [["fr", "maintenant"], ["en", "now"]] as const) {
    const read = async (id: string) => {
      const r = parseResume(await readFile(join(DEFAULT_TEMPLATES, lang, "widgets", id, "resume.json"), "utf8"));
      if ("errors" in r) throw new Error(r.errors.join("; "));
      return r;
    };
    const m = resolveResume(await read("meteo-ressac"), meteo, { now: new Date("2026-12-01T10:00") });
    if ("errors" in m) throw new Error(m.errors.join("; "));
    expect(m.figures, lang).toContainEqual({ day: null, value: "7", unit: "°", label });
    expect(m.figures, lang).toContainEqual({ day: "2026-12-01", value: "11", unit: "°", label: "max" });
    expect(m.figures, lang).toContainEqual({ day: "2026-12-01", value: "4", unit: "°", label: "min" });
    expect(m.curve.length, lang).toBe(3);
    const f = resolveResume(await read("flux"), { articles }, { now: new Date("2026-12-01T10:00") });
    if ("errors" in f) throw new Error(f.errors.join("; "));
    expect(f.reads.length, lang).toBe(5);
    expect(f.reads[0], lang).toEqual({ title: "Titre 0", source: "A", link: "https://a.test/0" });
  }
});
