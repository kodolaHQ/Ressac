import { describe, expect, it } from "vitest";
import { colourAlpha, drawnSlices, fromFrame, joinPieces, rectFromFrame, runsToPieces, scrollTarget, toFrame, type FrameQuad } from "../../core/hide/text-map";

describe("joinPieces", () => {
  it("drawnSlices drops a hidden piece and a <br> inside a run: masked, never hatched", () => {
    const pieces = [
      { text: "Jean", block: true },
      { text: "x", block: false, hidden: true as const },
      { text: "Dupont", block: false },
      { text: "\n", block: false, br: true as const },
      { text: "Paris", block: false },
    ];
    const j = joinPieces(pieces);
    expect(j.text).toBe("JeanxDupont\nParis");
    expect(drawnSlices([{ start: 0, end: 17 }], j, pieces)).toEqual([[{ piece: 0, from: 0, to: 4 }, { piece: 2, from: 0, to: 6 }, { piece: 4, from: 0, to: 5 }]]);
  });


  it("keeps a field's value apart from the text around it: a run never crosses a field's edge", () => {
    // piecesOf gives a field `block: true` and marks the next piece as a block too.
    const j = joinPieces([
      { text: "Nom :", block: true },
      { text: "Camille Aubrac", block: true, field: true },
      { text: "suite", block: true },
    ]);
    expect(j.text).toBe("Nom :\nCamille Aubrac\nsuite");
    expect(runsToPieces([{ start: 6, end: 20 }], j)).toEqual([[{ piece: 1, from: 0, to: 14 }]]);
  });

  it("joins inline pieces with nothing and block boundaries with a newline", () => {
    const j = joinPieces([
      { text: "Jean ", block: true },
      { text: "Dupont", block: false },
      { text: "Paris", block: true },
    ]);
    expect(j.text).toBe("Jean Dupont\nParis");
  });

  it("collapses whitespace as the agent's read does, and maps a run back over the whitespace as written", () => {
    const pieces = [{ text: "Tél : 06  12\n 34", block: true }];
    const j = joinPieces(pieces);
    expect(j.text).toBe("Tél : 06 12 34");
    // « 06 12 34 » covers the raw « 06  12\n 34 », whole.
    expect(runsToPieces([{ start: 6, end: 14 }], j)).toEqual([[{ piece: 0, from: 6, to: 16 }]]);
  });

  it("drops a line's leading whitespace and a blank node after a space, as the agent's read does", () => {
    const j = joinPieces([
      { text: "  Jean ", block: true },
      { text: "   ", block: false },
      { text: "Dupont", block: false },
      { text: " \n ", block: true },
      { text: "Paris", block: false },
    ]);
    expect(j.text).toBe("Jean Dupont\nParis");
    expect(runsToPieces([{ start: 0, end: 11 }], j)).toEqual([[{ piece: 0, from: 2, to: 7 }, { piece: 2, from: 0, to: 6 }]]);
  });

  it("keeps preformatted text as written, a line break per <br>, and hidden text in the text", () => {
    const j = joinPieces([
      { text: "a  b", block: true, pre: true },
      { text: "\n", block: false, br: true },
      { text: "\n", block: true, br: true },
      { text: "caché", block: false, hidden: true },
    ]);
    expect(j.text).toBe("a  b\n\ncaché");
  });
});

describe("runsToPieces", () => {
  const pieces = [
    { text: "Jean ", block: false },
    { text: "Dupont", block: false },
    { text: "Paris", block: true },
  ];
  const j = joinPieces(pieces);

  it("a run spanning two pieces maps to two slices", () => {
    expect(runsToPieces([{ start: 0, end: 11 }], j)).toEqual([[{ piece: 0, from: 0, to: 5 }, { piece: 1, from: 0, to: 6 }]]);
  });

  it("a run ending exactly at a piece boundary does not spill into the next piece", () => {
    expect(runsToPieces([{ start: 1, end: 5 }], j)).toEqual([[{ piece: 0, from: 1, to: 5 }]]);
  });

  it("the block newline belongs to no piece", () => {
    expect(runsToPieces([{ start: 5, end: 17 }], j)).toEqual([[{ piece: 1, from: 0, to: 6 }, { piece: 2, from: 0, to: 5 }]]);
  });
});

describe("colourAlpha", () => {
  it("reads the alpha after the colour's own name, never a digit in it", () => {
    expect(colourAlpha("color(display-p3 1 1 0)")).toBe(1);
    expect(colourAlpha("color(display-p3 1 1 0 / 0)")).toBe(0);
    expect(colourAlpha("rgb(1, 2, 3)")).toBe(1);
    expect(colourAlpha("rgba(1, 2, 3, 0)")).toBe(0);
    expect(colourAlpha("rgb(1 2 3 / 50%)")).toBe(0.5);
    expect(colourAlpha("transparent")).toBe(0);
  });
});

describe("frame quads", () => {
  // A 200×100 frame drawn at (100, 50), scaled ×2.
  const scaled: FrameQuad = { p1: [100, 50], p2: [500, 50], p4: [100, 250], width: 200, height: 100 };
  // The same frame turned a quarter clockwise around its top-left corner.
  const turned: FrameQuad = { p1: [300, 50], p2: [300, 250], p4: [200, 50], width: 200, height: 100 };

  it("maps a point of the embedder into a scaled or turned frame and back", () => {
    expect(toFrame(scaled, 140, 90)).toEqual({ x: 20, y: 20 });
    expect(toFrame(turned, 280, 70)).toEqual({ x: 20, y: 20 });
    expect(fromFrame(turned, 20, 20)).toEqual({ x: 280, y: 70 });
    expect(toFrame({ ...scaled, p4: [500, 50] }, 1, 1)).toBeNull();
  });

  it("a rect of the frame is the box around it in the embedder, clipped to the frame", () => {
    expect(rectFromFrame(scaled, { x: 10, y: 10, width: 20, height: 10 })).toEqual({ x: 120, y: 70, width: 40, height: 20 });
    expect(rectFromFrame(turned, { x: 10, y: 10, width: 20, height: 10 })).toEqual({ x: 280, y: 60, width: 10, height: 20 });
    expect(rectFromFrame(scaled, { x: 190, y: 0, width: 40, height: 10 })).toEqual({ x: 480, y: 50, width: 20, height: 20 });
    expect(rectFromFrame(scaled, { x: 300, y: 0, width: 10, height: 10 })).toBeNull();
  });

  it("an untransformed frame only translates, exactly: no float drift in a rect's place or size", () => {
    const flat: FrameQuad = { p1: [400.1, 100.3], p2: [700.1, 100.3], p4: [400.1, 220.3], width: 300, height: 120 };
    const r = { x: 50.7, y: 40.3, width: 97.9, height: 18.4 };
    expect(rectFromFrame(flat, r)).toEqual({ x: r.x + 400.1, y: r.y + 100.3, width: r.width, height: r.height });
    expect(toFrame(flat, 450.8, 140.6)).toEqual({ x: 450.8 - 400.1, y: 140.6 - 100.3 });
  });
});

describe("scrollTarget", () => {
  type E = { scrollTop: number; scrollLeft: number; scrollHeight: number; scrollWidth: number; clientHeight: number; clientWidth: number; oy: string; parent: E | null; root?: true };
  const box = (o: Partial<E>): E => ({ scrollTop: 0, scrollLeft: 0, scrollHeight: 100, scrollWidth: 100, clientHeight: 100, clientWidth: 100, oy: "visible", parent: null, ...o });
  const pick = (e: E, dy: number) => scrollTarget(e, 0, dy, (x) => ({ x: "visible", y: x.oy }), (x) => x.parent, (x) => !!x.root);
  const root = box({ root: true, scrollHeight: 5000 });
  const list = box({ oy: "auto", scrollHeight: 500, parent: root });
  const item = box({ parent: list });

  it("scrolls the nearest box that scrolls and can still move that way", () => {
    expect(pick(item, 40)).toBe(list);
    expect(pick(item, -40)).toBeNull();
    expect(pick({ ...item, parent: { ...list, scrollTop: 400 } }, 40)).toBeNull();
    expect(pick({ ...item, parent: { ...list, scrollTop: 400 } }, -40)?.scrollTop).toBe(400);
  });

  it("passes over a box that overflows without scrolling, and stops at the root", () => {
    expect(pick(box({ oy: "hidden", scrollHeight: 500, parent: root }), 40)).toBeNull();
    expect(pick(root, 40)).toBeNull();
  });
});
