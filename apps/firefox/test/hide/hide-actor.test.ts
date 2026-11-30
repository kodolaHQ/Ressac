import { describe, expect, test, vi } from "vitest";

// A minimal DOM: enough of the child's walk, pick, rects and scroll to run outside Firefox.
vi.stubGlobal("Node", { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9, DOCUMENT_FRAGMENT_NODE: 11 });
vi.stubGlobal("JSWindowActorParent", class {});
vi.stubGlobal("JSWindowActorChild", class {});
const { RessacHideChild, RessacHideParent } = await import("../../chrome/agent/hide-actor");

const BASE: Record<string, string> = { display: "block", visibility: "visible", opacity: "1", color: "rgb(0, 0, 0)", backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "none", backgroundClip: "border-box", fontSize: "16px", clip: "auto", clipPath: "none", overflow: "visible", overflowX: "visible", overflowY: "visible", whiteSpace: "normal", pointerEvents: "auto", colorScheme: "normal", paddingLeft: "0px", paddingTop: "0px", paddingRight: "0px", paddingBottom: "0px" };
const RECT = { x: 0, y: 0, width: 100, height: 20, left: 0, top: 0, right: 100, bottom: 20 };

function makeDoc(origin: string) {
  const doc: any = {
    nodeType: 9,
    nodePrincipal: { origin },
    defaultView: { scrollY: 0, getComputedStyle: (e: any) => ({ ...BASE, ...e.cs }), scrollBy: vi.fn(), frameElement: null },
    querySelector: () => null,
    querySelectorAll: () => [],
    at: [] as any[],
    elementsFromPoint: () => doc.at,
    elementFromPoint: () => doc.at[0] ?? null,
    // Each slice [from, to) of a text node is drawn 10 px per character on one line.
    createRange: () => {
      let from = 0, to = 0, node: any;
      return {
        setStart: (n: any, o: number) => ((node = n), (from = o)),
        setEnd: (_: any, o: number) => (to = o),
        selectNodeContents: (n: any) => ((node = n), (from = 0), (to = n.data.length)),
        getClientRects: () => [{ ...RECT, x: from * 10, left: from * 10, width: (to - from) * 10, right: to * 10, height: 10, bottom: 10, node }],
      };
    },
  };
  doc.documentElement = el(doc, "HTML", {});
  return doc;
}
function el(doc: any, tagName: string, cs: Record<string, string>, children: any[] = [], extra: Record<string, unknown> = {}): any {
  const e: any = { nodeType: 1, tagName, cs, ownerDocument: doc, childNodes: children, parentElement: null, parentNode: null, getRootNode: () => doc, checkVisibility: () => true, getBoundingClientRect: () => RECT, clientLeft: 0, clientTop: 0, clientWidth: 100, clientHeight: 20, ...extra };
  for (const c of children) {
    c.parentElement = e;
    c.parentNode = e;
    c.ownerDocument ??= doc;
  }
  return e;
}
const text = (data: string): any => ({ nodeType: 3, data, parentElement: null });
const span = (doc: any, cs: Record<string, string>, t: string) => el(doc, "SPAN", { display: "inline", ...cs }, [text(t)]);
function child(doc: any) {
  return Object.assign(new RessacHideChild(), { document: doc, contentWindow: doc.defaultView }) as any;
}
/** A 200×100 frame drawn at (100, 50), scaled ×2, holding `inner`. */
function frame(doc: any, inner: any, id = 7) {
  const f = el(doc, "IFRAME", { display: "inline" }, [], { contentDocument: inner, browsingContext: { id }, clientWidth: 200, clientHeight: 100, getBoxQuads: () => [{ p1: { x: 100, y: 50 }, p2: { x: 500, y: 50 }, p4: { x: 100, y: 250 } }] });
  inner.defaultView.frameElement = f;
  return f;
}

describe("the walk (the agent read's visibility rule)", () => {
  test("text a person cannot see is a hidden piece, a <br> its own piece, a same-origin frame's text in place, another origin's not", () => {
    const doc = makeDoc("https://a.test");
    const same = makeDoc("https://a.test");
    same.body = el(same, "BODY", {}, [text("Cadre")]);
    const other = makeDoc("https://b.test");
    other.body = el(other, "BODY", {}, [text("Autre")]);
    doc.body = el(doc, "BODY", {}, [
      text("Vu"),
      span(doc, { color: "rgba(0, 0, 0, 0)" }, "transparent"),
      span(doc, { fontSize: "2px" }, "minuscule"),
      span(doc, { color: "rgb(255, 255, 255)" }, "blanc"),
      el(doc, "BR", { display: "inline" }),
      frame(doc, same),
      frame(doc, other, 8),
    ]);
    const { pieces } = child(doc).receiveMessage({ name: "pieces" });
    expect(pieces).toEqual([
      { text: "Vu", block: true },
      { text: "transparent", block: false, hidden: true },
      { text: "minuscule", block: false, hidden: true },
      // The colour of the page's background is not hidden: it may sit over an image a sibling draws.
      { text: "blanc", block: false },
      { text: "\n", block: false, br: true },
      { text: "Cadre", block: true },
    ]);
  });

  test("a same-origin frame's slice is measured in the top viewport, through the frame's transform", () => {
    const doc = makeDoc("https://a.test");
    const inner = makeDoc("https://a.test");
    const t = text("Camille");
    t.isConnected = true;
    inner.body = el(inner, "BODY", {}, [t]);
    doc.body = el(doc, "BODY", {}, [frame(doc, inner)]);
    const c = child(doc);
    c.receiveMessage({ name: "pieces" });
    const { rects } = c.receiveMessage({ name: "rects", data: { slices: [[{ piece: 0, from: 1, to: 3 }]] } });
    // Drawn at x 10..30, y 0..10 in the frame: ×2 from (100, 50).
    expect(rects).toEqual([[{ x: 120, y: 50, width: 40, height: 20 }]]);
  });
});

describe("the pick", () => {
  test("text inside a shadow root is pickable", () => {
    const doc = makeDoc("https://a.test");
    const inner = el(doc, "SPAN", { display: "inline" }, [text("Camille Aubrac")]);
    const shadow: any = { nodeType: 11, childNodes: [inner], isUAWidget: () => false };
    const host = el(doc, "DIV", {}, [], { openOrClosedShadowRoot: shadow });
    shadow.host = host;
    inner.parentElement = null;
    inner.parentNode = shadow;
    inner.getRootNode = () => shadow;
    doc.body = el(doc, "BODY", {}, [host]);
    shadow.elementsFromPoint = () => [inner, host, doc.body];
    doc.at = [host, doc.body];
    expect(child(doc).receiveMessage({ name: "pickAt", data: { x: 5, y: 5 } })).toMatchObject({ text: "Camille Aubrac" });
  });

  test("text a person cannot see is not picked", () => {
    const doc = makeDoc("https://a.test");
    const ghost = span(doc, { color: "rgba(0, 0, 0, 0)" }, "Camille");
    doc.body = el(doc, "BODY", {}, [ghost]);
    doc.at = [ghost, doc.body];
    expect(child(doc).receiveMessage({ name: "pickAt", data: { x: 5, y: 5 } })).toBeNull();
  });

  test("white text over an image a sibling draws is pickable; 1 px or opacity 0 text is not", () => {
    const pick = (cs: Record<string, string>) => {
      const doc = makeDoc("https://a.test");
      const photo = el(doc, "DIV", { position: "absolute", backgroundImage: "url(photo.jpg)" });
      const name = span(doc, { color: "rgb(255, 255, 255)", ...cs }, "Jean Dupont");
      doc.body = el(doc, "BODY", {}, [photo, name]);
      doc.at = [name, photo, doc.body];
      return child(doc).receiveMessage({ name: "pickAt", data: { x: 5, y: 5 } });
    };
    expect(pick({})).toMatchObject({ text: "Jean Dupont" });
    expect(pick({ fontSize: "1px" })).toBeNull();
    expect(pick({ opacity: "0" })).toBeNull();
  });

  test("a point over a transformed frame is mapped into it, and the frame's answer back through its quad", async () => {
    const doc = makeDoc("https://a.test");
    const f = frame(doc, makeDoc("https://a.test"));
    doc.body = el(doc, "BODY", {}, [f]);
    doc.at = [f, doc.body];
    const hit = child(doc).receiveMessage({ name: "pickAt", data: { x: 140, y: 90 } });
    expect(hit.frame).toMatchObject({ browsingContextId: 7, x: 20, y: 20 });

    const sub = { at: vi.fn(async () => ({ text: "Camille", rect: { x: 10, y: 10, width: 20, height: 10 }, origin: "https://a.test" })) };
    const parent = Object.assign(new RessacHideParent(), {
      sendQuery: async () => hit,
      browsingContext: { children: [{ id: 7, currentWindowGlobal: { getActor: () => sub } }], top: { currentWindowGlobal: { documentPrincipal: { isContentPrincipal: true, originNoSuffix: "https://a.test" } } } },
    }) as any;
    expect(await parent.at("pickAt", 140, 90)).toEqual({ text: "Camille", rect: { x: 120, y: 70, width: 40, height: 20 }, origin: "https://a.test" });
    expect(sub.at).toHaveBeenCalledWith("pickAt", 20, 20);
  });
});

describe("the wheel", () => {
  const page = () => {
    const doc = makeDoc("https://a.test");
    const item = el(doc, "LI", {});
    const list = el(doc, "UL", { overflowY: "auto" }, [item], { scrollTop: 0, scrollLeft: 0, scrollHeight: 500, scrollWidth: 100, clientHeight: 100, scrollBy: vi.fn() });
    doc.body = el(doc, "BODY", {}, [list]);
    doc.body.parentElement = doc.documentElement;
    doc.at = [item, list, doc.body];
    return { doc, list };
  };

  test("scrolls the inner scrolling box under the pointer", () => {
    const { doc, list } = page();
    child(doc).receiveMessage({ name: "scrollBy", data: { x: 0, y: 40, px: 5, py: 5 } });
    expect(list.scrollBy).toHaveBeenCalledWith({ left: 0, top: 40, behavior: "instant" });
    expect(doc.defaultView.scrollBy).not.toHaveBeenCalled();
  });

  test("scrolls the page once the box is at its end, or with no pointer", () => {
    const { doc, list } = page();
    list.scrollTop = 400;
    child(doc).receiveMessage({ name: "scrollBy", data: { x: 0, y: 40, px: 5, py: 5 } });
    child(doc).receiveMessage({ name: "scrollBy", data: { x: 0, y: -40 } });
    expect(list.scrollBy).not.toHaveBeenCalled();
    expect(doc.defaultView.scrollBy).toHaveBeenCalledTimes(2);
  });

  test("a frame that cannot move hands the scroll back to the box around it", async () => {
    const doc = makeDoc("https://a.test");
    const f = frame(doc, makeDoc("https://b.test"));
    const box = el(doc, "DIV", { overflowY: "auto" }, [f], { scrollTop: 0, scrollLeft: 0, scrollHeight: 500, scrollWidth: 100, clientHeight: 100 });
    box.scrollBy = vi.fn(({ top }: any) => (box.scrollTop += top));
    doc.body = el(doc, "BODY", {}, [box]);
    doc.body.parentElement = doc.documentElement;
    doc.at = [f, box, doc.body];
    const c = child(doc);
    const sub = { scrollBy: vi.fn(async () => false) };
    const parent = Object.assign(new RessacHideParent(), {
      sendQuery: async (_: string, data: any) => c.receiveMessage({ name: "scrollBy", data }),
      browsingContext: { children: [{ id: 7, currentWindowGlobal: { getActor: () => sub } }] },
    }) as any;
    expect(await parent.scrollBy(0, 40, 140, 90)).toBe(true);
    expect(sub.scrollBy).toHaveBeenCalledWith(0, 40, 20, 20);
    expect(box.scrollBy).toHaveBeenCalledWith({ left: 0, top: 40, behavior: "instant" });

    sub.scrollBy.mockResolvedValueOnce(true);
    expect(await parent.scrollBy(0, 40, 140, 90)).toBe(true);
    expect(box.scrollBy).toHaveBeenCalledTimes(1);
  });
});
