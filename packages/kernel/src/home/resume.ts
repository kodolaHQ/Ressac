import { z } from "zod";
import { REFERENCE_MAX, evaluate, readPath, readReference } from "../pages/plan.js";
import { localUrl } from "../workflows/access.js";

// `resume.json`: what a home widget brings to the « Votre journée » tile, and its resolution on the widget's data into
// dated items. Pure and deterministic: no model, no clock but `now`, only references and fields read from the data.
// No case emits an image; a link is a string read from the data, and only http(s).

export const RESUME_MAX_BYTES = 32_768;
const ELEMENTS_MAX = 200;
const URL_MAX = 4096;
const CLOSED_MAX = 6;

const ref = z.string().min(1).superRefine((s, ctx) => {
  const r = readReference(s);
  if ("error" in r) ctx.addIssue({ code: "custom", message: `référence illisible : ${r.error}` });
});
const field = z.string().min(1).max(200);
const text = (max: number) => z.string().min(1).max(max);
const Ton = z.enum(["bon", "mauvais", "neutre"]);
const TonTable = z.strictObject({ champ: field, table: z.record(z.string(), Ton) });
const HOLE = /\{([\p{L}\p{N}_-]+)\}/gu;
const holes = (s: string) => [...s.matchAll(HOLE)].map((m) => m[1]!);

const Verdict = z
  .strictObject({
    elements: ref,
    date: field.optional(),
    phrase: text(200),
    trous: z.record(z.string(), field),
    si: z.strictObject({ champ: field, egal: z.union([z.string(), z.array(z.string()).min(1)]) }).optional(),
    sinon: text(200).optional(),
    ton: z.union([TonTable, Ton]).optional(),
  })
  .superRefine((v, ctx) => {
    for (const k of ["phrase", "sinon"] as const) {
      for (const h of holes(v[k] ?? "")) {
        if (!Object.hasOwn(v.trous, h)) ctx.addIssue({ code: "custom", path: [k], message: `trou non déclaré dans trous : ${h}` });
      }
    }
  });

const Figure = z
  .strictObject({ valeur: z.string().min(1).max(REFERENCE_MAX), unite: text(20).optional(), libelle: text(60), elements: ref.optional(), date: field.optional() })
  .superRefine((c, ctx) => {
    if ((c.date === undefined) !== (c.elements === undefined)) ctx.addIssue({ code: "custom", message: "date et elements vont ensemble" });
    // Without date, valeur is a reference on the data; with it, a field of each element.
    if (c.date === undefined) ref.safeParse(c.valeur).error?.issues.forEach((i) => ctx.addIssue({ code: "custom", path: ["valeur"], message: i.message }));
  });

export const Resume = z.strictObject({
  version: z.literal(1).optional(),
  verdict: Verdict.optional(),
  chiffres: z.array(Figure).min(1).max(3).optional(),
  courbe: z.strictObject({ points: ref, quand: field, valeur: field, unite: text(20).optional() }).optional(),
  moments: z
    .strictObject({ elements: ref, debut: field, fin: field.optional(), titre: field, sous_titre: field.optional(), ton: TonTable.optional(), lien: field.optional(), visio: field.optional() })
    .optional(),
  a_lire: z
    .strictObject({ elements: ref, titre: field, source: field.optional(), lien: field, date: field.optional(), max: z.number().int().min(1).max(6).optional() })
    .optional(),
  plus_tard: z.strictObject({ elements: ref, date: field, texte: text(200), lien: field.optional() }).optional(),
});
export type Resume = z.infer<typeof Resume>;
export type Ton = z.infer<typeof Ton>;

export type ResumeItems = {
  verdicts: Array<{ day: string; text: string; ton: Ton; start?: Date }>;
  /** `day` null: undated, it holds for today only. */
  figures: Array<{ day: string | null; value: string; unit?: string; label: string }>;
  curve: Array<{ at: Date; value: number }>;
  unit?: string;
  moments: Array<{ start: Date; end?: Date; allDay: boolean; title: string; subtitle?: string; ton?: Ton; link?: string; visio?: string }>;
  reads: Array<{ title: string; source?: string; link: string; day?: string }>;
  later: Array<{ day: string; text: string; link?: string }>;
  /** Per case, elements left out because a time, a value, a hole or a link could not be read. */
  dropped: Record<string, number>;
};

/** Reads `resume.json`'s text: size, JSON, schema. */
export function parseResume(source: string): Resume | { errors: string[] } {
  if (Buffer.byteLength(source, "utf8") > RESUME_MAX_BYTES) return { errors: [`resume.json trop grand (plus de ${RESUME_MAX_BYTES} octets)`] };
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { errors: ["resume.json : JSON illisible"] };
  }
  const r = Resume.safeParse(raw);
  return r.success ? r.data : { errors: r.error.issues.map((i) => `${i.path.join(".") || "resume"} : ${i.message}`) };
}

// ---- Times ----

const pad = (n: number) => String(n).padStart(2, "0");
/** Local day, YYYY-MM-DD. */
export const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** An ISO date-time (local without offset), a `YYYY-MM-DD` (all day, local) or a `HH:MM` (on `now`'s local day). */
export function parseWhen(v: unknown, now: Date): { at: Date; allDay: boolean } | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  let m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (m) {
    const [h, min, sec] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
    if (h > 23 || min > 59 || sec > 59) return null;
    return { at: new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, min, sec), allDay: false };
  }
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return localDay(at) === s ? { at, allDay: true } : null;
  }
  m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (m && Number(m[2]) <= 23 && Number(m[3]) <= 59 && parseWhen(m[1], now)) {
    const at = new Date(s.replace(" ", "T"));
    return Number.isNaN(at.getTime()) ? null : { at, allDay: false };
  }
  return null;
}

// ---- Reading values ----

class ResumeError extends Error {}

/** A short text from the data, as is. */
function textOf(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string" || v.trim() === "") return null;
  return v.trim();
}

/** A verdict hole: a time reads « 8h » / « 7h30 » in French, the locale's own way otherwise (« 7:30 AM », « 9 AM »). */
function holeOf(v: unknown, now: Date, locale: string): string | null {
  const t = textOf(v);
  const w = t === null ? null : parseWhen(t, now);
  if (!w || w.allDay) return t;
  return locale.startsWith("fr") ? `${w.at.getHours()}h${w.at.getMinutes() ? pad(w.at.getMinutes()) : ""}` : w.at.toLocaleTimeString(locale, { hour: "numeric", ...(w.at.getMinutes() ? { minute: "2-digit" } : {}) });
}

function linkOf(v: unknown): string | null {
  if (typeof v !== "string" || v.length > URL_MAX) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || localUrl(u.hostname)) return null;
  return v;
}

function value(c: string, reference: string, data: unknown): unknown {
  const r = readReference(reference);
  const e = "error" in r ? r : evaluate(r, data);
  if ("error" in e) throw new ResumeError(`${c} : ${e.error}`);
  return e.value;
}

/** A null list (the field exists, nothing harvested) drops the case and counts it; an absent path still throws. */
function list(c: string, reference: string, data: unknown, drop: (c: string) => void): unknown[] {
  const v = value(c, reference, data);
  if (v === null) { drop(c); return []; }
  if (!Array.isArray(v)) throw new ResumeError(`${c} : liste attendue`);
  return v.slice(0, ELEMENTS_MAX);
}

const tonOf = (t: z.infer<typeof TonTable>, e: unknown): Ton => {
  const k = readPath(e, t.champ);
  return (typeof k === "string" || typeof k === "number") && Object.hasOwn(t.table, String(k)) ? t.table[String(k)]! : "neutre";
};

/** Fills a phrase's holes from the element; null when a hole has no value. */
function fill(phrase: string, fields: Record<string, string>, e: unknown, read: (v: unknown) => string | null): string | null {
  let missing = false;
  const s = phrase.replace(HOLE, (_, h: string) => read(readPath(e, Object.hasOwn(fields, h) ? fields[h]! : h)) ?? ((missing = true), ""));
  return missing ? null : s;
}

/** A field whose values are a few strings that repeat (« Oui » / « Non »), not dates, times or addresses: a category. */
// A list of 2+ elements whose plain-string values repeat; a single object is never judged (accepted blind spot).
function closed(elements: unknown[], f: string): boolean {
  const values = elements.map((e) => readPath(e, f)).filter((v) => v !== undefined && v !== null && v !== "");
  // The clock does not matter here: only whether a value reads as a time.
  if (values.length < 2 || !values.every((v) => typeof v === "string" && !parseWhen(v, new Date(0)) && linkOf(v) === null)) return false;
  const distinct = new Set(values).size;
  return distinct <= CLOSED_MAX && distinct < values.length;
}

export const CLOSED_SET_ERROR = "verdict sans condition sur un champ à valeurs fermées";

/**
 * Refuses a verdict without `si` whose hole is a closed-set field, judged on a sample (example.json, live data), never
 * at render time. A missing path is left to resolveResume to report.
 */
export function closedSetErrors(resume: Resume, example: unknown): string[] {
  const v = resume.verdict;
  if (!v || v.si) return [];
  const r = readReference(v.elements);
  const e = "error" in r ? r : evaluate(r, example);
  if ("error" in e) return [];
  if (!Array.isArray(e.value)) return [];
  const elements = e.value.slice(0, ELEMENTS_MAX);
  return Object.values(v.trous).some((f) => closed(elements, f)) ? [CLOSED_SET_ERROR] : [];
}

// ---- Resolution ----

/** `locale`: the UI's, for the times written into a verdict (French by default). */
export function resolveResume(resume: Resume, data: unknown, o: { now: Date; locale?: string }): ResumeItems | { errors: string[] } {
  const { now } = o;
  const locale = o.locale ?? "fr";
  const out: ResumeItems = { verdicts: [], figures: [], curve: [], moments: [], reads: [], later: [], dropped: {} };
  const drop = (c: string) => (out.dropped[c] = (out.dropped[c] ?? 0) + 1);
  const when = (e: unknown, f: string) => parseWhen(readPath(e, f), now);
  const errors: string[] = [];
  const cases: Array<() => void> = [];

  const v = resume.verdict;
  if (v) cases.push(() => {
    const raw = value("verdict", v.elements, data);
    // Undated, the verdict holds for today: a single object, or a list's first element.
    let elements = Array.isArray(raw) ? raw.slice(0, ELEMENTS_MAX) : [raw];
    if (v.date === undefined) elements = elements.slice(0, 1);
    const seen = new Set<string>();
    for (const e of elements) {
      const at = v.date === undefined ? { at: now, allDay: true } : when(e, v.date);
      if (!at) { drop("verdict"); continue; }
      const day = localDay(at.at);
      if (seen.has(day)) continue;
      const k = v.si && readPath(e, v.si.champ);
      // An unreadable condition is not a false one: no `sinon` on a missing answer.
      if (v.si && (k === undefined || k === null || k === "")) { drop("verdict"); continue; }
      const holds = !v.si || ((typeof k === "string" || typeof k === "number" || typeof k === "boolean") && [v.si.egal].flat().includes(String(k)));
      // `sinon` only when `si` is false; a held `si` with an empty hole drops the verdict.
      const hole = (x: unknown) => holeOf(x, now, locale);
      const s = holds ? fill(v.phrase, v.trous, e, hole) : v.sinon !== undefined ? fill(v.sinon, v.trous, e, hole) : null;
      if (s === null) { if (holds) drop("verdict"); continue; }
      seen.add(day);
      const ton = v.ton === undefined ? "neutre" : typeof v.ton === "string" ? v.ton : tonOf(v.ton, e);
      out.verdicts.push({ day, text: s, ton, ...(at.allDay ? {} : { start: at.at }) });
    }
  });

  for (const c of resume.chiffres ?? []) cases.push(() => {
    const unit = c.unite === undefined ? {} : { unit: c.unite };
    if (c.elements === undefined || c.date === undefined) {
      const t = textOf(value("chiffres", c.valeur, data));
      if (t === null) { drop("chiffres"); return; }
      out.figures.push({ day: null, value: t, ...unit, label: c.libelle });
      return;
    }
    for (const e of list("chiffres", c.elements, data, drop)) {
      const at = when(e, c.date), t = textOf(readPath(e, c.valeur));
      if (!at || t === null) { drop("chiffres"); continue; }
      out.figures.push({ day: localDay(at.at), value: t, ...unit, label: c.libelle });
    }
  });

  const cu = resume.courbe;
  if (cu) cases.push(() => {
    for (const e of list("courbe", cu.points, data, drop)) {
      const at = when(e, cu.quand), raw = readPath(e, cu.valeur);
      const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
      if (!at || !Number.isFinite(n)) { drop("courbe"); continue; }
      out.curve.push({ at: at.at, value: n });
    }
    out.curve.sort((a, b) => a.at.getTime() - b.at.getTime());
    if (cu.unite !== undefined) out.unit = cu.unite;
  });

  const m = resume.moments;
  if (m) cases.push(() => {
    for (const e of list("moments", m.elements, data, drop)) {
      const start = when(e, m.debut), title = textOf(readPath(e, m.titre));
      if (!start || title === null) { drop("moments"); continue; }
      // A `HH:MM` end lands on the start's day; an end before the start is ignored (a point, not a span).
      const end = m.fin === undefined ? null : parseWhen(readPath(e, m.fin), start.at);
      const subtitle = m.sous_titre === undefined ? null : textOf(readPath(e, m.sous_titre));
      const link = m.lien === undefined ? null : linkOf(readPath(e, m.lien));
      // « Rejoindre »: https only, the link is a meeting's; a bad one drops the button, never the moment.
      const rawVisio = m.visio === undefined ? undefined : readPath(e, m.visio);
      const visio = rawVisio === undefined || rawVisio === null ? null : linkOf(rawVisio);
      if (rawVisio !== undefined && rawVisio !== null && (visio === null || !visio.startsWith("https:"))) drop("moments");
      out.moments.push({
        start: start.at, ...(end && end.at > start.at ? { end: end.at } : {}), allDay: start.allDay, title,
        ...(subtitle === null ? {} : { subtitle }), ...(m.ton ? { ton: tonOf(m.ton, e) } : {}), ...(link === null ? {} : { link }),
        ...(visio?.startsWith("https:") ? { visio } : {}),
      });
    }
    out.moments.sort((a, b) => a.start.getTime() - b.start.getTime());
  });

  const r = resume.a_lire;
  if (r) cases.push(() => {
    for (const e of list("a_lire", r.elements, data, drop)) {
      if (out.reads.length >= (r.max ?? 6)) break;
      const title = textOf(readPath(e, r.titre)), link = linkOf(readPath(e, r.lien));
      const source = r.source === undefined ? null : textOf(readPath(e, r.source));
      const at = r.date === undefined ? undefined : when(e, r.date);
      if (title === null || link === null || at === null) { drop("a_lire"); continue; }
      out.reads.push({ title, ...(source === null ? {} : { source }), link, ...(at ? { day: localDay(at.at) } : {}) });
    }
  });

  const p = resume.plus_tard;
  if (p) cases.push(() => {
    // texte: a phrase with {holes} (fields of the element), or a field.
    const phrase = holes(p.texte).length > 0;
    for (const e of list("plus_tard", p.elements, data, drop)) {
      const at = when(e, p.date), t = phrase ? fill(p.texte, {}, e, textOf) : textOf(readPath(e, p.texte));
      const link = p.lien === undefined ? null : linkOf(readPath(e, p.lien));
      if (!at || t === null) { drop("plus_tard"); continue; }
      out.later.push({ day: localDay(at.at), text: t, ...(link === null ? {} : { link }) });
    }
    out.later.sort((a, b) => a.day.localeCompare(b.day));
  });

  for (const run of cases) {
    try {
      run();
    } catch (e) {
      if (!(e instanceof ResumeError)) throw e;
      errors.push(e.message);
    }
  }
  return errors.length > 0 ? { errors } : out;
}
