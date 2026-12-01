import type { ShownWidget, Wire } from "../../shared/api";
import type { Journee } from "../../../../packages/kernel/src/home/journee";

// The tile's model → view mapping, pure: positions on the 06:00–24:00 line, labels, the curve, the pin menu.

export type JourneeView = Wire<Journee>;
export type JourneeMoment = JourneeView["moments"][number];

const START = 6;
const SPAN = 24 - START;

const pad = (n: number) => String(n).padStart(2, "0");
export const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Calls `f` when the local day changes (checked each minute: a Mac waking catches up at once). Returns the stop. */
export function onNewDay(f: () => void): () => void {
  let day = localDay(new Date());
  const timer = setInterval(() => {
    const now = localDay(new Date());
    if (now === day) return;
    day = now;
    f();
  }, 60_000);
  return () => clearInterval(timer);
}
/**
 * Percent along `day`'s 06:00–24:00 line; earlier (another day, before 06:00) pins at 0, later at 100. By the wall
 * clock, not the time elapsed since midnight: on a daylight-saving day that is an hour off the fixed ticks.
 */
export function linePos(at: string | Date, day: string): number {
  const d = new Date(at);
  const local = localDay(d);
  if (local !== day) return local < day ? 0 : 100;
  const h = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  return Math.min(100, Math.max(0, ((h - START) / SPAN) * 100));
}

/** « 8h », « 14h30 » in French; the locale's short time elsewhere. */
export function hourLabel(at: string, locale: string): string {
  const d = new Date(at);
  if (!locale.startsWith("fr")) return d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  return `${d.getHours()}h${d.getMinutes() ? pad(d.getMinutes()) : ""}`;
}

/** « 8h–10h », « 14h30 », or null for an all-day moment. */
export function momentTime(m: Pick<JourneeMoment, "start" | "end" | "allDay">, locale: string): string | null {
  if (m.allDay) return null;
  return m.end ? `${hourLabel(m.start, locale)}–${hourLabel(m.end, locale)}` : hourLabel(m.start, locale);
}

const JOIN_BEFORE_MS = 10 * 60_000;

/** « Rejoindre » shows from 10 minutes before a meeting's start until its end (its start when it has none). */
export function joinable(m: Pick<JourneeMoment, "start" | "end" | "allDay" | "visio">, now: Date | null): boolean {
  if (!m.visio || m.allDay || !now) return false;
  const t = now.getTime();
  return t >= new Date(m.start).getTime() - JOIN_BEFORE_MS && t <= new Date(m.end ?? m.start).getTime();
}

/** A title's two clauses, split at its first comma: the tone colours the second. */
export function splitTitle(text: string): [string, string] {
  const i = text.indexOf(", ");
  return i < 0 ? [text, ""] : [text.slice(0, i + 1), text.slice(i + 1)];
}

/** The narrowest a label gets on the line, in percent. */
const LABEL_MIN = 16;

/**
 * The timeline's items: `left` and `width` (percent) of the bar or point, `row` so that neither bars nor labels of a
 * row overlap (bars and labels both need room), and `room`, the label's width before
 * the next item of its row, from `labelLeft`. All-day moments are left out: they sit above the line.
 */
export function placeMoments(moments: JourneeMoment[], day: string): Array<{ m: JourneeMoment; left: number; width: number; row: number; room: number; labelLeft: number }> {
  const rows: number[] = []; // where each row is free again
  const placed = moments
    .filter((m) => !m.allDay)
    .map((m) => {
      const left = linePos(m.start, day);
      const width = m.end ? Math.max(0, linePos(m.end, day) - left) : 0;
      let row = rows.findIndex((free) => free <= left);
      if (row < 0) row = rows.length;
      rows[row] = Math.max(left + LABEL_MIN, left + width);
      return { m, left, width, row };
    });
  return placed.map((x) => {
    const next = placed.find((y) => y.row === x.row && y.left > x.left);
    const room = Math.max(LABEL_MIN, (next?.left ?? 100) - x.left);
    // Near the line's end the label slides left to stay inside.
    return { ...x, room, labelLeft: Math.min(x.left, 100 - room) };
  });
}

/** The curve in a 1000×100 box: its line, its filled area, and where its highest value sits. */
export function curveShape(points: Array<{ at: string; value: number }>, day: string): { line: string; area: string; top: { x: number; value: number } } | null {
  if (points.length < 2) return null;
  const values = points.map((p) => p.value);
  const min = Math.min(...values), max = Math.max(...values);
  // 10–90: the stroke stays inside the box.
  const y = (v: number) => (max === min ? 50 : 90 - ((v - min) / (max - min)) * 80);
  const xy = points.map((p) => [linePos(p.at, day) * 10, y(p.value)] as const).sort((a, b) => a[0] - b[0]);
  const line = xy.map(([x, v]) => `${x.toFixed(1)},${v.toFixed(1)}`).join(" ");
  const highest = points.reduce((a, b) => (b.value > a.value ? b : a));
  return { line, area: `${xy[0]![0].toFixed(1)},100 ${line} ${xy.at(-1)![0].toFixed(1)},100`, top: { x: linePos(highest.at, day), value: highest.value } };
}

/** The widgets « Toujours en titre » offers: every one with a verdict this week, plus the pinned one. */
export function pinChoices(j: JourneeView, pinned: string | undefined): string[] {
  return [...new Set([...j.verdictWidgets, ...(pinned ? [pinned] : [])])];
}

/** The period's own date line: « samedi 28 novembre », or the week's first and last day. */
export function rangeLabel(j: JourneeView, locale: string): [string, string] {
  const f = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });
  return [f(j.range.from), f(j.range.to)];
}

/**
 * The tile takes the room the window leaves below it only for a day with moments or reads: figures, a curve, « Plus
 * tard » items or invitations alone size it to their content (no empty band, the widgets right under it).
 */
export function fillsHome(j: JourneeView): boolean {
  return j.moments.length + j.reads.length > 0 || j.days.some((d) => d.moments.length + d.notes.length > 0);
}

export type Invitation = "agenda" | "mails" | "flux";

/**
 * What the tile invites the user to set up: Agenda or Mails hidden under it with nothing connected (a private space
 * cannot connect; one on the grid shows its own « Brancher »; none while a first read is in flight), and a first feed
 * while no Flux has one. Never one the user hid with its cross (`dismissed`).
 */
export function invitations(widgets: ShownWidget[], dismissed: readonly Invitation[] = []): Invitation[] {
  const unconnected = (["agenda", "mails"] as const).filter((k) =>
    widgets.some((w) => w.id === k && "connections" in w && w.hidden && w.connections?.empty && !w.connections.reading && w.connections.profile !== null),
  );
  const feeds = widgets.some((w) => "flux" in w && !!w.flux?.feeds.length);
  return [...unconnected, ...(feeds ? [] : (["flux"] as const))].filter((k) => !dismissed.includes(k));
}

/**
 * « Votre ville ? » while Météo has no city. Hidden at once on a pick, while the home read it was made on (`pickedOn`) is
 * still the one shown; a newer read still without a city (the host could not save it) asks again.
 */
export function asksCity(widgets: ShownWidget[], pickedOn: ShownWidget[] | null): boolean {
  return widgets !== pickedOn && widgets.some((w) => "meteo" in w && w.meteo?.place === null);
}

/**
 * Agenda or Mails under the tile, connected and read, with nothing in the shown period: a quiet line says so (never
 * with its « Brancher » invitation: that one needs nothing connected). One on the grid shows its own card.
 */
export function emptySources(widgets: ShownWidget[], j: JourneeView): Array<"agenda" | "mails"> {
  const read = (k: string) => widgets.some((w) => w.id === k && "connections" in w && w.hidden && w.connections && !w.connections.empty && w.connections.profile !== null);
  const moments = j.period === "week" ? j.days.flatMap((d) => d.moments) : j.moments;
  return [
    ...(read("agenda") && !moments.some((m) => m.widget === "agenda") ? (["agenda"] as const) : []),
    ...(read("mails") && !j.reads.some((r) => r.widget === "mails") ? (["mails"] as const) : []),
  ];
}
