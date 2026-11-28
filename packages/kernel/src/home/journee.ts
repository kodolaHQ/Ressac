import { localDay, type ResumeItems, type Ton } from "./resume.js";

// « Votre journée »: every widget's resolved summary merged into one model for a period. Pure and deterministic:
// no model, no clock but `now`. Nothing is guessed: a day a source has no data for stays empty.

export type JourneePeriod = "today" | "tomorrow" | "week";
export type JourneeSource = { id: string; name: string; order: number; items: ResumeItems };
type Moment = ResumeItems["moments"][number] & { widget: string };
type Figure = Omit<ResumeItems["figures"][number], "day"> & { widget: string };
type Note = Omit<ResumeItems["later"][number], "day"> & { widget: string };

export type Journee = {
  period: JourneePeriod;
  range: { from: string; to: string };
  /** `widget`, on every item: the id of the widget it comes from (reads keep `source`, their site's name). Null for the week: the UI builds it. */
  title: { text: string; ton: Ton; widget: string } | null;
  /** Losing verdicts, one per source, at most 2. */
  summary: Array<{ text: string; widget: string }>;
  figures: Figure[];
  curve: { points: ResumeItems["curve"]; unit?: string; widget: string } | null;
  /** Today or tomorrow only, by start. */
  moments: Moment[];
  /** Today or tomorrow only: `plus_tard` items dated on the shown day. */
  notes: Note[];
  /**
   * Week only, one column per day from today. `figures`: at most two dated figures from one source, the first with some
   * that day (sources with a curve first, then home order). `missing`: names of sources whose dated data (verdicts, figures, curve, moments) stops before that day.
   */
  days: Array<{ day: string; verdict?: { text: string; ton: Ton; widget: string }; figures: Figure[]; moments: Moment[]; notes: Note[]; missing: string[] }>;
  /** Week only: the day with the most `bon` verdicts (earliest on a tie); the UI builds the sentence. */
  bestDay: { day: string; widget: string; name: string } | null;
  reads: Array<ResumeItems["reads"][number] & { widget: string }>;
  later: Array<ResumeItems["later"][number] & { widget: string }>;
  /** Every widget with a verdict on any of the 7 days from today, in home order: « Toujours en titre » offers these. */
  verdictWidgets: string[];
  /** Every link the tile opens (reads, notes, later, the moments' « Rejoindre »); moments open their widget's detail otherwise. */
  links: string[];
  /** No widget with a resume.json (valid or not). */
  empty: boolean;
  /** Sources exist, but nothing shows for this period. */
  quiet: boolean;
};

const LATER_DAYS = 30;
const WINDOW_START_HOUR = 6;

const shift = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
const fromDay = (day: string) => new Date(`${day}T00:00:00`);

/** A moment belongs to a day when it starts that day, or is a span from before that reaches the day's 06:00 window. */
function onDay(m: ResumeItems["moments"][number], day: string): boolean {
  if (localDay(m.start) === day) return true;
  const windowStart = fromDay(day).setHours(WINDOW_START_HOUR);
  return m.end !== undefined && m.start.getTime() < fromDay(day).getTime() && m.end.getTime() > windowStart;
}

type Candidate = { text: string; ton: Ton; start?: Date; widget: string; order: number };

/** Title rule: pinned, then bon/mauvais before neutre, then the earliest upcoming start (past starts and none after), then home order. */
function rank(c: Candidate[], pinned: string | undefined, now: Date): Candidate[] {
  const upcoming = (x: Candidate) => (x.start !== undefined && x.start >= now ? x.start.getTime() : Infinity);
  const key = (x: Candidate) => [x.widget === pinned ? 0 : 1, x.ton === "neutre" ? 1 : 0, upcoming(x), x.order];
  return [...c].sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i]! - kb[i]!;
    return 0;
  });
}

/** `declared`: widgets with a resume.json, valid or not (by default, the sources). */
export function composeJournee(sources: JourneeSource[], o: { now: Date; period: JourneePeriod; pinned?: string; declared?: number }): Journee {
  const { now, period, pinned } = o;
  const ordered = [...sources].sort((a, b) => a.order - b.order);
  const today = localDay(now);
  const first = period === "tomorrow" ? shift(now, 1) : now;
  const shown = Array.from({ length: period === "week" ? 7 : 1 }, (_, i) => localDay(shift(first, i)));
  const range = { from: shown[0]!, to: shown.at(-1)! };
  const laterEnd = localDay(shift(now, LATER_DAYS));

  const verdictsOn = (day: string) =>
    rank(ordered.flatMap((s) => s.items.verdicts.filter((v) => v.day === day).map((v) => ({ ...v, widget: s.id, order: s.order }))), pinned, now);
  // Undated figures hold for today only.
  const figuresOn = (day: string) =>
    ordered.flatMap((s) => s.items.figures.filter((f) => (f.day ?? today) === day).map(({ day: _, ...f }) => ({ ...f, widget: s.id })));
  const momentsOn = (day: string) =>
    ordered
      .flatMap((s) => s.items.moments.filter((m) => onDay(m, day)).map((m) => ({ ...m, widget: s.id })))
      .sort((a, b) => a.start.getTime() - b.start.getTime());
  const notesOn = (day: string) =>
    ordered.flatMap((s) => s.items.later.filter((l) => l.day === day).map(({ day: _, ...l }) => ({ ...l, widget: s.id })));

  let title: Journee["title"] = null;
  let summary: Journee["summary"] = [];
  let figures: Figure[] = [];
  let curve: Journee["curve"] = null;
  let moments: Journee["moments"] = [];
  let notes: Note[] = [];
  let days: Journee["days"] = [];
  let bestDay: Journee["bestDay"] = null;

  if (period === "week") {
    // The last day a source's dated data reaches: a day inside it with nothing is a day without events, not missing.
    const lastDay = (s: JourneeSource) =>
      [
        ...s.items.verdicts.map((v) => v.day),
        ...s.items.figures.flatMap((f) => (f.day === null ? [] : [f.day])),
        ...s.items.curve.map((p) => localDay(p.at)),
        ...s.items.moments.map((m) => localDay(m.end ?? m.start)),
      ].reduce<string | null>((a, d) => (a === null || d > a ? d : a), null);
    const reach = ordered.map((s) => ({ name: s.name, last: lastDay(s) }));
    // One source per column head: a curve's source first (the weather, in practice), then home order.
    const headOrder = [...ordered].sort((a, b) => Number(b.items.curve.length > 0) - Number(a.items.curve.length > 0));
    const headFigures = (day: string): Figure[] => {
      for (const s of headOrder) {
        const f = s.items.figures.filter((x) => x.day === day);
        if (f.length > 0) return f.slice(0, 2).map(({ day: _, ...x }) => ({ ...x, widget: s.id }));
      }
      return [];
    };
    let best = 0;
    days = shown.map((day) => {
      const ranked = verdictsOn(day);
      const [v] = ranked;
      const bon = ranked.filter((x) => x.ton === "bon");
      if (bon.length > best) {
        best = bon.length;
        bestDay = { day, widget: bon[0]!.widget, name: ordered.find((x) => x.id === bon[0]!.widget)!.name };
      }
      const dayMoments = momentsOn(day);
      const dayFigures = headFigures(day);
      const missing = reach.filter((s) => s.last !== null && day > s.last).map((s) => s.name);
      return { day, ...(v ? { verdict: { text: v.text, ton: v.ton, widget: v.widget } } : {}), figures: dayFigures, moments: dayMoments, notes: notesOn(day), missing };
    });
  } else {
    const day = shown[0]!;
    const [win, ...rest] = verdictsOn(day);
    if (win) title = { text: win.text, ton: win.ton, widget: win.widget };
    summary = rest.slice(0, 2).map((v) => ({ text: v.text, widget: v.widget }));
    figures = figuresOn(day);
    for (const s of ordered) {
      const points = s.items.curve.filter((p) => localDay(p.at) === day);
      if (points.length === 0) continue;
      curve = { points, ...(s.items.unit === undefined ? {} : { unit: s.items.unit }), widget: s.id };
      break;
    }
    moments = momentsOn(day);
    notes = notesOn(day);
  }

  const inShown = (day: string) => shown.includes(day);
  const reads = ordered.flatMap((s) => s.items.reads.filter((r) => r.day === undefined || inShown(r.day)).map((r) => ({ ...r, widget: s.id })));
  // Moments after the period, like `plus_tard`, go to « Plus tard » within 30 days of today.
  const isLater = (day: string) => day > range.to && day <= laterEnd;
  const later = ordered
    .flatMap((s) => [
      ...s.items.later.filter((l) => isLater(l.day)).map((l) => ({ ...l, widget: s.id })),
      ...s.items.moments
        .filter((m) => isLater(localDay(m.start)))
        .map((m) => ({ day: localDay(m.start), text: m.title, ...(m.link === undefined ? {} : { link: m.link }), widget: s.id })),
    ])
    .sort((a, b) => a.day.localeCompare(b.day));

  const shownMoments = period === "week" ? days.flatMap((d) => d.moments) : moments;
  const shownNotes = period === "week" ? days.flatMap((d) => d.notes) : notes;
  const links = [
    ...new Set([...[...shownNotes, ...reads, ...later].flatMap((x) => (x.link === undefined ? [] : [x.link])), ...shownMoments.flatMap((m) => (m.visio === undefined ? [] : [m.visio]))]),
  ];
  const empty = (o.declared ?? sources.length) === 0;
  const shows =
    title !== null || curve !== null || days.some((d) => d.verdict) ||
    [summary, figures, shownMoments, shownNotes, reads, later, days.flatMap((d) => d.figures)].some((a) => a.length > 0);
  const quiet = !empty && !shows;

  const weekDays = Array.from({ length: 7 }, (_, i) => localDay(shift(now, i)));
  const verdictWidgets = ordered.filter((s) => s.items.verdicts.some((v) => weekDays.includes(v.day))).map((s) => s.id);
  return { period, range, title, summary, figures, curve, moments, notes, days, bestDay, reads, later, verdictWidgets, links, empty, quiet };
}
