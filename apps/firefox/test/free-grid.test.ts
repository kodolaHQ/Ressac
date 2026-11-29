import { describe, expect, it } from "vitest";
import type { FreePlacement } from "../../../packages/kernel/src/home/schemas";
import { moveFree, freeGuides, FREE_WIDTH, resizeFree, fillTile, unfillTile } from "../ui/free-grid";

const place = (o: Partial<FreePlacement> = {}): FreePlacement => ({ id: "a", x: 0, y: 0, w: 200, h: 180, ...o });

describe("moveFree", () => {
  it("stops at another widget's edge without moving it", () => {
    const other = place({ id: "b", x: 400 });
    const r = moveFree({ p: place(), x: 350, y: 0, others: [other], widthPx: 1000 });
    expect(r).toEqual({ id: "a", x: 200, y: 0, w: 200, h: 180 });
    expect(other).toEqual({ id: "b", x: 400, y: 0, w: 200, h: 180 });
  });

  it("never goes beyond x + l ≤ 1000", () => {
    const r = moveFree({ p: place({ x: 100 }), x: 950, y: 0, others: [], widthPx: 1000 });
    expect(r.x + r.w).toBeLessThanOrEqual(FREE_WIDTH);
    expect(r.x).toBe(800);
  });

  it("also stops when coming from the right and from the bottom", () => {
    const other = place({ id: "b", x: 400, y: 200 });
    expect(moveFree({ p: place({ x: 700, y: 200 }), x: 450, y: 200, others: [other], widthPx: 1000 }).x).toBe(600);
    expect(moveFree({ p: place({ x: 400, y: 0 }), x: 400, y: 300, others: [other], widthPx: 1000 }).y).toBe(20);
  });

  it("does not teleport the preview on a diagonal drag: a single axis is bounded", () => {
    // The neighbour is at the bottom right; the horizontal axis moved the most: its left edge wins, y stays where the pointer
    // put it (no jump to the neighbour's (200, 20) corner).
    const other = place({ id: "b", x: 400, y: 200 });
    const r = moveFree({ p: place(), x: 350, y: 304, others: [other], widthPx: 1000 });
    expect(r.x).toBe(200);
    expect(r.y).toBe(304);
  });

  it("compares both axes in pixels: on a narrow home, the vertical wins", () => {
    // 350 ‰ of 500 px = 175 px, less than the 304 vertical px: the top edge wins.
    const other = place({ id: "b", x: 400, y: 200 });
    const r = moveFree({ p: place(), x: 350, y: 304, others: [other], widthPx: 500 });
    expect(r.x).toBe(350);
    expect(r.y).toBe(20);
  });

  it("a long drag crosses a neighbour up to the right edge, without moving it", () => {
    // The pointer goes well beyond the neighbour (500…750): the preview flies over it and stops at the right edge (1000 - 250).
    const other = place({ id: "b", x: 500, w: 250 });
    const r = moveFree({ p: place({ w: 250 }), x: 1200, y: 0, others: [other], widthPx: 1000 });
    expect(r.x).toBe(750);
    expect(r.x + r.w).toBe(FREE_WIDTH);
    expect(other).toEqual({ id: "b", x: 500, y: 0, w: 250, h: 180 });
  });

  it("a neighbour stuck to the right edge stops the drag: the targeted spot is taken", () => {
    // Target 1200 brought back to the right edge (750), which is exactly the 750…1000 neighbour: we stop at the near edge.
    const other = place({ id: "b", x: 750, w: 250 });
    const r = moveFree({ p: place({ w: 250 }), x: 1200, y: 0, others: [other], widthPx: 1000 });
    expect(r.x).toBe(500);
    expect(r.x + r.w).toBe(750);
  });
});

describe("resizeFree", () => {
  it("clamps the size between min and max", () => {
    const large = resizeFree({ p: place(), w: 900, h: 900, min: { w: 100, h: 90 }, max: { w: 500, h: 360 }, others: [] });
    expect(large).toMatchObject({ w: 500, h: 360 });
    const small = resizeFree({ p: place(), w: 1, h: 1, min: { w: 100, h: 90 }, max: { w: 500, h: 360 }, others: [] });
    expect(small).toMatchObject({ w: 100, h: 90 });
  });

  it("does not overflow the home's right side", () => {
    const r = resizeFree({ p: place({ x: 900 }), w: 300, h: 180, min: { w: 50, h: 90 }, max: { w: 500, h: 360 }, others: [] });
    expect(r.x + r.w).toBeLessThanOrEqual(FREE_WIDTH);
    expect(r.w).toBe(100);
  });

  it("stops at a neighbour's left edge, never overlapping", () => {
    const other = place({ id: "b", x: 500 });
    const r = resizeFree({ p: place(), w: 900, h: 180, min: { w: 167, h: 90 }, max: { w: 900, h: 360 }, others: [other] });
    expect(r.x + r.w).toBe(500);
    expect(r.w).toBe(500);
  });

  it("stops at the top edge of a neighbour placed at the bottom left (exact case from the review)", () => {
    // The neighbour overlaps the widget's width (300…600 vs 500…700) without being to its right: growing h would touch it.
    const p = place({ x: 500, y: 0, w: 200, h: 90 });
    const other = place({ id: "b", x: 300, y: 200, w: 300, h: 90 });
    const r = resizeFree({ p, w: 200, h: 290, min: { w: 100, h: 90 }, max: { w: 500, h: 360 }, others: [other] });
    expect(r.h).toBe(200);
    expect(r.y + r.h).toBeLessThanOrEqual(other.y);
    expect(r.x < other.x + other.w && other.x < r.x + r.w).toBe(true); // the widths do overlap
  });

  it("does not step back into a neighbour on its left when dragging for the minimum", () => {
    // p = 900…1000, neighbour on the left = 750…850: stepping back to fit the minimum (200 ‰) must not overlap it.
    const other = place({ id: "b", x: 750, y: 0, w: 100, h: 180 });
    const r = resizeFree({ p: place({ x: 900, w: 100, h: 180 }), w: 200, h: 180, min: { w: 200, h: 90 }, max: { w: 500, h: 360 }, others: [other] });
    expect(r.x).toBeGreaterThanOrEqual(other.x + other.w);
    expect(r.x + r.w).toBeLessThanOrEqual(FREE_WIDTH);
    expect(r.x < other.x + other.w && other.x < r.x + r.w && r.y < other.y + other.h && other.y < r.y + r.h).toBe(false);
  });

  it("steps back instead of going below the minimum near the right edge", () => {
    // The minimum (200 ‰) does not fit after x = 950: the widget slides left, its width stays at the minimum.
    const r = resizeFree({ p: place({ x: 950 }), w: 200, h: 180, min: { w: 200, h: 90 }, max: { w: 500, h: 360 }, others: [] });
    expect(r.x).toBe(800);
    expect(r.w).toBe(200);
    expect(r.x + r.w).toBe(FREE_WIDTH);
  });
});

describe("freeGuides", () => {
  it("returns a guide when the left edges coincide", () => {
    // 400 ‰ of 1280 px: the guide is returned in pixels, not in thousandths.
    const r = freeGuides({ p: place({ x: 400 }), others: [place({ id: "b", x: 400, y: 300 })], widthPx: 1280 });
    expect(r.x).toContain(512);
  });

  it("returns no guide without alignment", () => {
    const r = freeGuides({ p: place({ x: 100 }), others: [place({ id: "b", x: 700, y: 300 })], widthPx: 1000 });
    expect(r.x).not.toContain(100);
    expect(r.x).not.toContain(700);
  });

  it("returns a guide for an off-grid neighbour, within one snap step", () => {
    // Neighbour at 333 ‰, preview snapped at 335 ‰: 2 px apart, under the 5 ‰ step (5 px for 1000 px).
    const r = freeGuides({ p: place({ x: 335 }), others: [place({ id: "b", x: 333, y: 300 })], widthPx: 1000 });
    expect(r.x).toContain(335);
  });
});

describe("fillTile", () => {
  const tile = place({ id: "journee", x: 300, y: 100, w: 400, h: 300 });
  it("takes the full width and the given height; what is beside or below moves down as one block, what is above stays", () => {
    const above = place({ id: "above", x: 500, y: 0, h: 80 });
    const beside = place({ id: "beside", x: 0, y: 150, h: 200 });
    const below = place({ id: "below", x: 600, y: 450, h: 100 });
    const r = fillTile([above, tile, beside, below], "journee", 700);
    expect(r).toEqual([above, { ...tile, x: 0, w: FREE_WIDTH, h: 700 }, { ...beside, y: 800 }, { ...below, y: 1100 }]);
    // Nothing overlaps the tile.
    for (const p of r.slice(2)) expect(p.y).toBeGreaterThanOrEqual(100 + 700);
  });
  it("moves nothing already far enough below, and no tile changes nothing", () => {
    const far = place({ id: "far", y: 2000 });
    expect(fillTile([tile, far], "journee", 500)[1]).toEqual(far);
    expect(fillTile([far], "journee", 500)).toEqual([far]);
  });
  const apart = (a: FreePlacement, b: FreePlacement) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  const expectApart = (ps: FreePlacement[]) => {
    for (const a of ps) for (const b of ps) if (a !== b) expect(apart(a, b), `${a.id} over ${b.id}`).toBe(true);
  };
  it("a drop under the tile never makes two widgets overlap once the tile pushes them again", () => {
    const top = place({ id: "journee", x: 0, y: 0, w: FREE_WIDTH, h: 300 });
    const H = 900;
    // A above B in one column; A above C in another column.
    for (const second of [place({ id: "b", x: 0, y: 700 }), place({ id: "c", x: 500, y: 700 })]) {
      const saved = [top, place({ id: "a", x: 0, y: 400 }), second];
      const shown = fillTile(saved, "journee", H);
      const others = shown.filter((q) => q.id !== "a");
      // The reported drop (A to shown 1000), then a sweep of drops over both columns.
      for (const x of [0, 250, 500, 800]) for (let y = 900; y <= 1600; y += 50) {
        const p = moveFree({ p: shown[1]!, x, y, others, widthPx: 1000 });
        expectApart(fillTile(unfillTile(saved, "journee", H, p), "journee", H));
      }
    }
    // A widget beside the tile that starts above its top (shift 1300): a short widget dropped low would be saved wholly
    // above the tile's top; a widget above the tile in the other column could then be covered.
    const tile2 = place({ id: "journee", x: 500, y: 500, w: 500, h: 300 });
    const saved = [tile2, place({ id: "x", x: 0, y: 100, w: 250, h: 600 }), place({ id: "w", x: 500, y: 0, w: 500, h: 180 }), place({ id: "a", x: 600, y: 900, w: 250 })];
    const shown = fillTile(saved, "journee", H);
    const others = shown.filter((q) => q.id !== "a");
    for (const x of [0, 250, 500, 750]) for (let y = 1400; y <= 2400; y += 50) {
      const p = moveFree({ p: shown[3]!, x, y, others, widthPx: 1000 });
      const after = fillTile(unfillTile(saved, "journee", H, p), "journee", H);
      expectApart(after);
      // Never back above the tile.
      expect(after[3]!.y).toBeGreaterThanOrEqual(500 + H);
    }
  });
  it("a drag on the shown layout follows the pointer 1:1, stops at the tile's shown rectangle and stays where dropped", () => {
    const H = 700;
    const a = place({ id: "a", x: 0, y: 150, h: 200 });
    const b = place({ id: "b", x: 600, y: 450, h: 100 });
    const above = place({ id: "above", x: 500, y: 0, h: 80 });
    const saved = [above, tile, a, b];
    const shown = fillTile(saved, "journee", H);
    const drag = (id: string, dx: number, dy: number) => {
      const p0 = shown.find((q) => q.id === id)!;
      const others = shown.filter((q) => q.id !== id);
      const p = moveFree({ p: p0, x: p0.x + dx, y: p0.y + dy, others, widthPx: 1000 });
      return { p, after: fillTile(unfillTile(saved, "journee", H, p), "journee", H) };
    };
    // Under the tile: the dragged widget is at its shown start plus the pointer's move, and nothing overlaps once dropped.
    for (const [id, dx, dy] of [["b", 0, 60], ["a", 200, 400], ["a", 0, 1000]] as const) {
      const p0 = shown.find((q) => q.id === id)!;
      const { p, after } = drag(id, dx, dy);
      expect(p).toEqual({ ...p0, x: p0.x + dx, y: p0.y + dy });
      expectApart(after);
    }
    // Up against the tile: stopped at its shown bottom (full width), not at its saved one.
    expect(drag("a", 0, -300).p.y).toBe(100 + H);
    // From above the tile, down past it: stopped at the tile's shown top.
    expect(drag("above", 0, 200).p.y).toBe(100 - 80);
    // The tile itself: only its y is saved, its saved size and x kept.
    expect(unfillTile(saved, "journee", H, { ...shown[1]!, y: 40 })[1]).toEqual({ ...tile, y: 40 });
  });
});
