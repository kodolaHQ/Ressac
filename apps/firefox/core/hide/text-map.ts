// « Cacher pour l'agent »: the page's visible text as one string, and the way back from its offsets to text nodes.

/**
 * A text node's data; `block` is true when a block boundary precedes it. `field`: a form field's value (its own block),
 * measured as the field's box, never as text nodes. `hidden`: text the agent reads but a person cannot see (the agent
 * read's visibility rule): part of the text, never hatched nor picked. `pre`: its whitespace is kept as written. `br`: a
 * <br>, one line break whatever comes before it (its text is "\n", never measured).
 */
export type TextPiece = { text: string; block: boolean; field?: true; hidden?: true; pre?: true; br?: true };

/** The joined text; `piece[i]` and `offset[i]`: where its character i comes from (piece -1: a line break between blocks). */
export type Joined = { text: string; piece: number[]; offset: number[] };

/**
 * The pieces joined the way the agent's text read lays them out (page-actor.ts readDisplayed): whitespace collapsed to
 * one space (none at a line's start, none for a blank node after a space), kept as written in preformatted text and
 * field values, a line break at a block boundary unless one is there, one per <br>.
 */
export function joinPieces(pieces: TextPiece[]): Joined {
  let text = "";
  const piece: number[] = [];
  const offset: number[] = [];
  const add = (s: string, p: number, o: number) => {
    text += s;
    for (let k = 0; k < s.length; k++) {
      piece.push(p);
      offset.push(p < 0 ? -1 : o + k);
    }
  };
  const newline = () => text === "" || text.endsWith("\n");
  pieces.forEach((p, i) => {
    if (p.block && !newline()) add("\n", -1, 0);
    if (p.br) return add("\n", i, 0);
    if (p.pre || p.field) return add(p.text, i, 0);
    if (!p.text.trim()) {
      if (!(newline() || /\s$/.test(text))) add(" ", i, 0);
      return;
    }
    // Each whitespace run becomes one space standing for its first character; a line's leading one is dropped.
    for (const m of p.text.matchAll(/\s+|\S+/g)) {
      if (/\S/.test(m[0])) add(m[0], i, m.index);
      else if (m.index || !newline()) add(" ", i, m.index);
    }
  });
  return { text, piece, offset };
}

/** Each run [start, end) of the joined text as the piece slices [from, to) it covers, in piece order. */
export function runsToPieces(runs: { start: number; end: number }[], j: Joined): { piece: number; from: number; to: number }[][] {
  return runs.map(({ start, end }) => {
    const out: { piece: number; from: number; to: number }[] = [];
    for (let k = Math.max(0, start); k < Math.min(end, j.text.length); k++) {
      const p = j.piece[k]!, o = j.offset[k]!;
      if (p < 0) continue;
      const last = out.at(-1);
      if (last?.piece === p) last.to = Math.max(last.to, o + 1);
      else out.push({ piece: p, from: o, to: o + 1 });
    }
    return out;
  });
}

/** runsToPieces without what is never drawn: text a person cannot see and a <br> stay masked, never hatched. */
export function drawnSlices(runs: { start: number; end: number }[], j: Joined, pieces: TextPiece[]): { piece: number; from: number; to: number }[][] {
  return runsToPieces(runs, j).map((run) => run.filter((s) => !pieces[s.piece]?.hidden && !pieces[s.piece]?.br));
}

// <visibility-rule> The agent read's rule for text a person cannot see, the same lines in core/hide/text-map.ts and
// chrome/agent/page-actor.ts (a module shared by two actor entries would become a chunk the jar does not ship);
// test/hide/visibility-rule.test.ts keeps the two copies equal.
/**
 * `unseen`: text transparent (but not gradient text, drawn by its background) or the colour of its background.
 * `stealthy`: rendered, yet faded, tiny, clipped, collapsed or off screen.
 */
export function visibilityRule(doc: Document) {
  const view = doc.defaultView!;
  // A dark colour scheme may paint the canvas dark: the page's background is then unknown ("").
  // The meta tag does not show in the computed `color-scheme`.
  const scheme = `${view.getComputedStyle(doc.documentElement).colorScheme} ${doc.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? ""}`;
  const canvas = /dark/.test(scheme) ? "" : "rgb(255, 255, 255)";
  const backgrounds = new WeakMap<Element, string>();
  /** The colour behind an element's text, "" when unknown (an image or gradient is behind it). */
  const background = (el: Element | null): string => {
    if (!el) return canvas;
    const known = backgrounds.get(el);
    if (known !== undefined) return known;
    const cs = el.ownerDocument.defaultView!.getComputedStyle(el);
    const c = cs.backgroundColor;
    const r = cs.backgroundImage && cs.backgroundImage !== "none" ? "" : !c || alpha(c) < 0.1 ? background(el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null)) : c;
    backgrounds.set(el, r);
    return r;
  };
  const numbers = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
  const rgb = (c: string) => numbers(c).slice(0, 3);
  const alpha = (c: string) => (c === "transparent" ? 0 : (numbers(c)[3] ?? 1));
  /** Text a person cannot see: transparent (but not gradient text, drawn by its background) or its background's colour. */
  const unseen = (el: Element, cs: CSSStyleDeclaration) =>
    (alpha(cs.color) < 0.1 && cs.backgroundClip !== "text") || sameColour(cs.color, background(el));
  const sameColour = (a: string, b: string) => {
    const [x, y] = [rgb(a), rgb(b)];
    return x.length === 3 && y.length === 3 && Math.abs(x[0]! - y[0]!) + Math.abs(x[1]! - y[1]!) + Math.abs(x[2]! - y[2]!) < 24;
  };
  /** Rendered, yet a person cannot see it. */
  const stealthy = (el: Element, cs: CSSStyleDeclaration) => {
    if (Number(cs.opacity) < 0.05 || parseFloat(cs.fontSize) < 4) return true;
    if (/rect\(0|inset\(50%|inset\(100%/.test(cs.clip + cs.clipPath)) return true;
    if (cs.display.startsWith("inline") || cs.display === "contents") return false;
    const r = el.getBoundingClientRect();
    return ((r.width <= 1 || r.height <= 1) && cs.overflow !== "visible") || r.right < -50 || r.bottom + view.scrollY < -50 || r.left < -2000;
  };
  return { unseen, stealthy };
}
// </visibility-rule>

/** A computed colour's alpha: after "/" (modern syntax), else a legacy rgba()'s 4th value, else 1. Only what follows "(" counts: `display-p3` holds a digit. */
export function colourAlpha(c: string): number {
  if (c === "transparent") return 0;
  const inner = c.slice(c.indexOf("(") + 1);
  const slash = inner.split("/")[1];
  if (slash !== undefined) return parseFloat(slash) / (slash.includes("%") ? 100 : 1);
  const parts = inner.split(",");
  return parts.length === 4 ? parseFloat(parts[3]!) : 1;
}

type Point = [number, number];
type Rect = { x: number; y: number; width: number; height: number };
/**
 * A frame's content box as drawn in its embedder's viewport (getBoxQuads: transforms included): its top-left, top-right
 * and bottom-left corners, and its untransformed size, the frame's own viewport.
 * shortcut: the mapping is affine (rotate, scale, skew); a perspective transform maps slightly off. Upgrade if a site needs it.
 */
export type FrameQuad = { p1: Point; p2: Point; p4: Point; width: number; height: number };

/** The frame's linear map [a b; c d] (frame px to embedder px): an untransformed frame's is exactly [1 0; 0 1]. */
const linear = (q: FrameQuad) => {
  const w = q.width || 1, h = q.height || 1;
  // A corner's float subtraction leaves 1 or 0 a hair off: snapped, so an untransformed frame translates exactly.
  const snap = (v: number) => (Math.abs(v - 1) < 1e-9 ? 1 : Math.abs(v) < 1e-9 ? 0 : v);
  return { a: snap((q.p2[0] - q.p1[0]) / w), b: snap((q.p4[0] - q.p1[0]) / h), c: snap((q.p2[1] - q.p1[1]) / w), d: snap((q.p4[1] - q.p1[1]) / h) };
};

/** A point of the embedder's viewport in the frame's own viewport, or null (a flat quad). */
export function toFrame(q: FrameQuad, x: number, y: number): { x: number; y: number } | null {
  const { a, b, c, d } = linear(q);
  const det = a * d - b * c;
  if (!det || !q.width || !q.height) return null;
  const [dx, dy] = [x - q.p1[0], y - q.p1[1]];
  return { x: (d * dx - b * dy) / det, y: (a * dy - c * dx) / det };
}

/** A point of the frame's own viewport in its embedder's. */
export function fromFrame(q: FrameQuad, x: number, y: number): { x: number; y: number } {
  const { a, b, c, d } = linear(q);
  return { x: q.p1[0] + a * x + b * y, y: q.p1[1] + c * x + d * y };
}

/** A rect of the frame's viewport as the box around it in its embedder's, clipped to the frame's box; null when outside it. */
export function rectFromFrame(q: FrameQuad, r: Rect): Rect | null {
  // Clipped in the frame's own px; a side left whole keeps its exact size (no float drift for an untransformed frame).
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y), x1 = Math.min(q.width, r.x + r.width), y1 = Math.min(q.height, r.y + r.height);
  if (x1 <= x0 || y1 <= y0) return null;
  const w = x0 === r.x && x1 === r.x + r.width ? r.width : x1 - x0, h = y0 === r.y && y1 === r.y + r.height ? r.height : y1 - y0;
  const { a, b, c, d } = linear(q);
  if (!b && !c && a > 0 && d > 0) return { x: q.p1[0] + a * x0, y: q.p1[1] + d * y0, width: a * w, height: d * h };
  const pts = [fromFrame(q, x0, y0), fromFrame(q, x0 + w, y0), fromFrame(q, x0, y0 + h), fromFrame(q, x0 + w, y0 + h)];
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  return { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** What `scrollTarget` reads of an element. */
export type Scrollable = { scrollTop: number; scrollLeft: number; scrollHeight: number; scrollWidth: number; clientHeight: number; clientWidth: number };
const SCROLLS = new Set(["auto", "scroll", "overlay"]);

/**
 * What a wheel of (dx, dy) over `el` scrolls, as a person's wheel would: the nearest of it and its ancestors (`parentOf`)
 * that scrolls and can still move that way, or null for the page's viewport (reached at the root, or nothing found).
 */
export function scrollTarget<E extends Scrollable>(el: E | null, dx: number, dy: number, overflow: (e: E) => { x: string; y: string }, parentOf: (e: E) => E | null, isRoot: (e: E) => boolean): E | null {
  const can = (pos: number, size: number, view: number, d: number) => (d > 0 ? pos + view < size - 1 : d < 0 ? pos > 0 : false);
  for (let e = el; e && !isRoot(e); e = parentOf(e)) {
    const o = overflow(e);
    if (SCROLLS.has(o.y) && e.scrollHeight > e.clientHeight && can(e.scrollTop, e.scrollHeight, e.clientHeight, dy)) return e;
    if (SCROLLS.has(o.x) && e.scrollWidth > e.clientWidth && can(e.scrollLeft, e.scrollWidth, e.clientWidth, dx)) return e;
  }
  return null;
}
