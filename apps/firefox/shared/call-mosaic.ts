// How a call's floating window lays out its videos (chrome/agent/call-actor.ts).

/** The most videos shown side by side. */
const GRID_MAX = 9;
/** The most videos shown in a strip under a featured one. */
const STRIP_MAX = 4;
/** A video this many times larger than the next one on the page is featured: a shared screen, the speaker's view. */
const FEATURED = 3;

export interface Mosaic {
  /** How many of the videos are shown, from the first. */
  shown: number;
  /** The first video takes the window's width, the others a strip under it. */
  featured: boolean;
  columns: number;
  /** The rows' relative heights. */
  rows: number[];
  /** The window's shape that leaves no bars around 16:9 videos. */
  width: number;
  height: number;
}

/** The layout of videos of these areas on the page, the largest first (at least one). */
export function mosaic(areas: number[]): Mosaic {
  const n = areas.length;
  if (n > 1 && areas[0]! >= FEATURED * areas[1]!) {
    const shown = Math.min(n, 1 + STRIP_MAX);
    return { shown, featured: true, columns: shown - 1, rows: [4, 1], width: 64, height: 45 };
  }
  const shown = Math.min(n, GRID_MAX);
  const columns = shown <= 2 ? 1 : shown <= 6 ? 2 : 3;
  const rows = Math.ceil(shown / columns);
  return { shown, featured: false, columns, rows: Array(rows).fill(1), width: 16 * columns, height: 9 * rows };
}
