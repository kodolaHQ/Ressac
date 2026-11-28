import { localDay, type ResumeItems, type Ton } from "./resume.js";

// « Votre journée »: every widget's resolved summary merged into one model for a period. Pure and deterministic:
// no model, no clock but `now`. Nothing is guessed: a day a source has no data for stays empty.

export type JourneePeriod = "today" | "tomorrow" | "week";
export type JourneeSource = { id: string; name: string; order: number; items: ResumeItems };
type Moment = ResumeItems["moments"][number] & { source: string };
type Figure = Omit<ResumeItems["figures"][number], "day"> & { source: string };
type Note = Omit<ResumeItems["later"][number], "day"> & { source: string };

export type Journee = {
  period: JourneePeriod;
  range: { from: string; to: string };
  title: { text: string; ton: Ton; source: string } | null;
  /** Losing verdicts, one per source, at most 2. */
  summary: Array<{ text: string; source: string }>;
  figures: Figure[];
  curve: { points: ResumeItems["curve"]; unit?: string; source: string } | null;
  /** Today or tomorrow only; `lane` keeps overlapping moments apart on the timeline. */
  moments: Array<Moment & { lane: number }>;
  /** Today or tomorrow only: `plus_tard` items dated on the shown day. */
  notes: Note[];
  /** Week only, one column per day from today. `missing`: names of sources with day-bound data but none that day. */
  days: Array<{ day: string; verdict?: { text: string; ton: Ton; source: string }; figures: Figure[]; moments: Moment[]; notes: Note[]; missing: string[] }>;
  /** Week only: the day with the most `bon` verdicts (earliest on a tie); the UI builds the sentence. */
  bestDay: { day: string; source: string; name: string } | null;
  reads: Array<ResumeItems["reads"][number] & { source: string }>;
  later: Array<ResumeItems["later"][number] & { source: string }>;
  /** Every link the tile renders. */
  links: string[];
  /** No source at all. */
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

type Candidate = { text: string; ton: Ton; start?: Date; source: string; order: number };

/** Title rule: pinned, then bon/mauvais before neutre, then the earliest upcoming start (past starts and none after), then home order. */
function rank(c: Candidate[], pinned: string | undefined, now: Date): Candidate[] {
  const upcoming = (x: Candidate) => (x.start !== undefined && x.start >= now ? x.start.getTime() : Infinity);
  const key = (x: Candidate) => [x.source === pinned ? 0 : 1, x.ton === "neutre" ? 1 : 0, upcoming(x), x.order];
  return [...c].sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i]! - kb[i]!;
    return 0;
  });
}

/** Greedy lanes: a point holds its lane for 1 ms, a span until its end. All-day moments sit on lane 0. */
function withLanes(ms: Moment[]): Array<Moment & { lane: number }> {
  const ends: number[] = [];
  return ms.map((m) => {
    if (m.allDay) return { ...m, lane: 0 };
    const s = m.start.getTime();
    let lane = ends.findIndex((e) => e <= s);
    if (lane < 0) lane = ends.length;
    ends[lane] = m.end?.getTime() ?? s + 1;
    return { ...m, lane };
  });
}

export function composeJournee(sources: JourneeSource[], o: { now: Date; period: JourneePeriod; pinned?: string }): Journee {
  const { now, period, pinned } = o;
  const ordered = [...sources].sort((a, b) => a.order - b.order);
  const today = localDay(now);
  const first = period === "tomorrow" ? shift(now, 1) : now;
  const shown = Array.from({ length: period === "week" ? 7 : 1 }, (_, i) => localDay(shift(first, i)));
  const range = { from: shown[0]!, to: shown.at(-1)! };
  const laterEnd = localDay(shift(now, LATER_DAYS));

  const verdictsOn = (day: string) =>
    rank(ordered.flatMap((s) => s.items.verdicts.filter((v) => v.day === day).map((v) => ({ ...v, source: s.id, order: s.order }))), pinned, now);
  // Undated figures hold for today only.
  const figuresOn = (day: string) =>
    ordered.flatMap((s) => s.items.figures.filter((f) => (f.day ?? today) === day).map(({ day: _, ...f }) => ({ ...f, source: s.id })));
  const momentsOn = (day: string) =>
    ordered
      .flatMap((s) => s.items.moments.filter((m) => onDay(m, day)).map((m) => ({ ...m, source: s.id })))
      .sort((a, b) => a.start.getTime() - b.start.getTime());
  const notesOn = (day: string) =>
    ordered.flatMap((s) => s.items.later.filter((l) => l.day === day).map(({ day: _, ...l }) => ({ ...l, source: s.id })));

  let title: Journee["title"] = null;
  let summary: Journee["summary"] = [];
  let figures: Figure[] = [];
  let curve: Journee["curve"] = null;
  let moments: Journee["moments"] = [];
  let notes: Note[] = [];
  let days: Journee["days"] = [];
  let bestDay: Journee["bestDay"] = null;

  if (period === "week") {
    // Reads and later do not depend on the day, so they never make a source « missing ».
    const dayBound = (s: JourneeSource) => s.items.verdicts.length + s.items.figures.length + s.items.moments.length + s.items.curve.length > 0;
    let best = 0;
    days = shown.map((day) => {
      const ranked = verdictsOn(day);
      const [v] = ranked;
      const bon = ranked.filter((x) => x.ton === "bon");
      if (bon.length > best) {
        best = bon.length;
        bestDay = { day, source: bon[0]!.source, name: ordered.find((x) => x.id === bon[0]!.source)!.name };
      }
      const dayMoments = momentsOn(day);
      const dayFigures = figuresOn(day);
      const has = (s: JourneeSource) =>
        s.items.verdicts.some((x) => x.day === day) || [...dayMoments, ...dayFigures].some((x) => x.source === s.id) || s.items.curve.some((p) => localDay(p.at) === day);
      const missing = ordered.filter((s) => dayBound(s) && !has(s)).map((s) => s.name);
      return { day, ...(v ? { verdict: { text: v.text, ton: v.ton, source: v.source } } : {}), figures: dayFigures, moments: dayMoments, notes: notesOn(day), missing };
    });
    // Set inside the map callback, which TypeScript's narrowing does not see.
    const b = bestDay as Journee["bestDay"];
    title = { text: "Votre semaine", ton: b ? "bon" : "neutre", source: b?.source ?? "" };
  } else {
    const day = shown[0]!;
    const [win, ...rest] = verdictsOn(day);
    if (win) title = { text: win.text, ton: win.ton, source: win.source };
    summary = rest.slice(0, 2).map((v) => ({ text: v.text, source: v.source }));
    figures = figuresOn(day);
    for (const s of ordered) {
      const points = s.items.curve.filter((p) => localDay(p.at) === day);
      if (points.length === 0) continue;
      curve = { points, ...(s.items.unit === undefined ? {} : { unit: s.items.unit }), source: s.id };
      break;
    }
    moments = withLanes(momentsOn(day));
    notes = notesOn(day);
  }

  const inShown = (day: string) => shown.includes(day);
  const reads = ordered.flatMap((s) => s.items.reads.filter((r) => r.day === undefined || inShown(r.day)).map((r) => ({ ...r, source: s.id })));
  // Moments after the period, like `plus_tard`, go to « Plus tard » within 30 days of today.
  const isLater = (day: string) => day > range.to && day <= laterEnd;
  const later = ordered
    .flatMap((s) => [
      ...s.items.later.filter((l) => isLater(l.day)).map((l) => ({ ...l, source: s.id })),
      ...s.items.moments
        .filter((m) => isLater(localDay(m.start)))
        .map((m) => ({ day: localDay(m.start), text: m.title, ...(m.link === undefined ? {} : { link: m.link }), source: s.id })),
    ])
    .sort((a, b) => a.day.localeCompare(b.day));

  const shownMoments = period === "week" ? days.flatMap((d) => d.moments) : moments;
  const shownNotes = period === "week" ? days.flatMap((d) => d.notes) : notes;
  const links = [...new Set([...shownMoments, ...shownNotes, ...reads, ...later].flatMap((x) => (x.link === undefined ? [] : [x.link])))];
  const empty = sources.length === 0;
  // The week title is always there, so it does not count.
  const shows =
    (period !== "week" && title !== null) || curve !== null || days.some((d) => d.verdict) ||
    [summary, figures, shownMoments, shownNotes, reads, later, days.flatMap((d) => d.figures)].some((a) => a.length > 0);
  const quiet = !empty && !shows;

  return { period, range, title, summary, figures, curve, moments, notes, days, bestDay, reads, later, links, empty, quiet };
}
