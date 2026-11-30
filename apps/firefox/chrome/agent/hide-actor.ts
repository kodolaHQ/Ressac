// « Cacher pour l'agent »: the read-only eye in the page. The child answers the parent's questions only (what text is
// at a point, the page's visible text pieces, the rects of text slices); it listens to nothing, so the page never sees
// a pointer while picking: Ressac's layer over the <browser> captures it and asks here with coordinates. All drawing
// is the parent's. Nothing is added to, styled in or selected in the page. Packaged: a change here needs build:ui.

import { colourAlpha as alpha, type FrameQuad, joinPieces, rectFromFrame, scrollTarget, type TextPiece, toFrame, visibilityRule } from "../../core/hide/text-map";

// The agent read's filter (page-actor.ts readDisplayed): the same skipped tags, UA widget roots and same-origin frames;
// its rule for text a person cannot see is core/hide/text-map.ts visibilityRule (`stealthy` only, see `clear`). Copied, not imported: a module shared
// by two actor entries would become a chunk the jar does not ship.
const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "TITLE", "SELECT", "TEXTAREA", "svg"]);
const FADED = 0.05;
/** Far above any passport value: the parent refuses what is too long, this only bounds a message. */
const TEXT_MAX = 10_000;
const RECT_MAX = 100_000;

type Rect = { x: number; y: number; width: number; height: number };
type Frame = { frame: { browsingContextId: number; x: number; y: number; quad: FrameQuad } };
type Hit = { text: string; rect: Rect } | Frame | null;

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
const styleOf = (el: Element) => el.ownerDocument.defaultView!.getComputedStyle(el);
/** The element's own shadow root, unless a UA widget's (a text input's value, video controls): the agent read skips those. */
const ownRoot = (el: Element): ShadowRoot | null => {
  const own = (el as any).openOrClosedShadowRoot as (ShadowRoot & { isUAWidget(): boolean }) | null;
  return own && !own.isUAWidget() ? own : null;
};
/** Transparent text (but not gradient text, drawn by its background). Not the agent read's `unseen`: a colour matching
 * the ancestors' background may sit over an image a sibling draws (white text on a header photo), and a person sees it. */
const clear = (cs: CSSStyleDeclaration) => alpha(cs.color) < 0.1 && cs.backgroundClip !== "text";
const parentOf = (n: Node): Element | null => (n as Element).assignedSlot ?? n.parentElement ?? ((n.parentNode as ShadowRoot | null)?.host ?? null);
/** Seen as a box: visibility visible and opacity, with the ancestors', at least FADED (piecesOf's rule for an element). */
const seen = (el: Element): boolean => {
  if (styleOf(el).visibility !== "visible") return false;
  let o = 1;
  for (let e: Element | null = el; e; e = parentOf(e)) if ((o *= Number(styleOf(e).opacity)) < FADED) return false;
  return true;
};
/** A box a person sees with something drawn on it (a colour or an image): it hides what lies under it. */
const painted = (el: Element): boolean => {
  const cs = styleOf(el);
  return (alpha(cs.backgroundColor) > 0 || cs.backgroundImage !== "none") && seen(el);
};

/** Finite, non-negative size, within RECT_MAX: what a compromised process sends is never a huge or NaN drawing. */
function bounded(v: any): Rect | null {
  if (!v || typeof v !== "object") return null;
  const n = [v.x, v.y, v.width, v.height];
  if (!n.every((x) => typeof x === "number" && Number.isFinite(x))) return null;
  const c = (x: number, lo: number) => Math.min(RECT_MAX, Math.max(lo, x));
  return { x: c(v.x, -RECT_MAX), y: c(v.y, -RECT_MAX), width: c(v.width, 0), height: c(v.height, 0) };
}
const plain = (r: DOMRect): Rect => bounded({ x: r.x, y: r.y, width: r.width, height: r.height })!;
const finite = (...n: unknown[]) => n.every((x) => typeof x === "number" && Number.isFinite(x));
/** A frame's quad as a compromised process may send it: finite corners within RECT_MAX, a size within it, else null. */
function boundedQuad(v: any): FrameQuad | null {
  const pt = (p: any) => (Array.isArray(p) && p.length === 2 && finite(p[0], p[1]) && Math.abs(p[0]) <= RECT_MAX && Math.abs(p[1]) <= RECT_MAX ? ([p[0], p[1]] as [number, number]) : null);
  const [p1, p2, p4] = [pt(v?.p1), pt(v?.p2), pt(v?.p4)];
  const ok = (n: unknown) => finite(n) && (n as number) >= 0 && (n as number) <= RECT_MAX;
  return p1 && p2 && p4 && ok(v.width) && ok(v.height) ? { p1, p2, p4, width: v.width, height: v.height } : null;
}

/**
 * The text nodes under `root` the agent's text read takes, in order, each with whether a block boundary precedes it,
 * and the <br>s. One walk for the page's pieces, a pick and its frozen text: no display:none, visibility other than
 * visible, skipped tag or UA widget root; a same-origin frame's text in place, as the agent read has it. Text a person
 * cannot see (the agent read's `stealthy`, a transparent colour, or an opacity with the ancestors' under FADED) is a `hidden` piece: in
 * the text the kernel masks, never hatched nor picked.
 */
function piecesOf(root: Element, fields = false): { nodes: (Text | Element)[]; pieces: TextPiece[] } {
  const nodes: (Text | Element)[] = [];
  const pieces: TextPiece[] = [];
  const rule = visibilityRule(root.ownerDocument);
  // The context above `root`: its ancestors' opacity, stealth and tags (a display:none ancestor leaves root unrendered).
  let above = 1;
  let stealth = false;
  for (let e = parentOf(root); e; e = parentOf(e)) {
    if (SKIP.has(e.tagName)) return { nodes, pieces };
    const cs = styleOf(e);
    above *= Number(cs.opacity);
    stealth ||= rule.stealthy(e, cs);
  }
  if (!(root as any).checkVisibility?.()) return { nodes, pieces };
  const origin = (root.ownerDocument as any).nodePrincipal?.origin;
  let block = false;
  const push = (p: Omit<TextPiece, "block">, node: Text | Element) => {
    pieces.push({ ...p, block });
    nodes.push(node);
    block = false;
  };
  const walk = (node: Node, opacity: number, visible: boolean, pre: boolean, stealth: boolean): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node as Text).data;
      if (!visible || !text) return;
      const parent = node.parentElement;
      const hidden = stealth || opacity < FADED || !parent || clear(styleOf(parent));
      push({ text, ...(pre ? { pre: true as const } : {}), ...(hidden ? { hidden: true as const } : {}) }, node as Text);
      return;
    }
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      for (const c of node.childNodes) walk(c, opacity, visible, pre, stealth);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (SKIP.has(el.tagName) && !(fields && el.tagName === "TEXTAREA")) return;
    const cs = styleOf(el);
    if (cs.display === "none") return;
    // The agent read breaks the line at each <br>, whether or not a line break is already there.
    if (el.tagName === "BR") return push({ text: "\n", br: true }, el);
    const o = opacity * Number(cs.opacity);
    const hidden = stealth || rule.stealthy(el, cs);
    const isBlock = !cs.display.startsWith("inline") && cs.display !== "contents";
    if (isBlock) block = true;
    const v = cs.visibility === "visible";
    const keep = cs.whiteSpace.startsWith("pre") || cs.whiteSpace === "break-spaces";
    // The marks' walk only: a text field's value (the agent's text read skips it, its HTML read masks it) as its own block.
    if (fields && (el.tagName === "TEXTAREA" || el.tagName === "INPUT")) {
      // Its value, never its markup's default text (a cleared textarea keeps it as children); only a field a person sees.
      const value = v && !hidden && o >= FADED && !clear(cs) && fieldValue(el);
      if (value) {
        block = true;
        push({ text: value, field: true }, el);
        block = true;
      }
      return;
    }
    const shadow = ownRoot(el);
    if (shadow) walk(shadow, o, v, keep, hidden);
    else if (el.tagName === "SLOT") {
      const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
      for (const c of assigned.length ? assigned : el.childNodes) walk(c, o, v, keep, hidden);
    } else if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      let inner: Document | null = null;
      try {
        inner = (el as HTMLIFrameElement).contentDocument;
      } catch {}
      // Another origin's frame is never in the agent's read of this page (it answers for itself, in its own process).
      if (inner?.body && (inner as any).nodePrincipal?.origin === origin) walk(inner.body, o, v, keep, hidden);
    } else for (const c of el.childNodes) walk(c, o, v, keep, hidden);
    if (isBlock) block = true;
  };
  walk(root, above, true, false, stealth);
  return { nodes, pieces };
}

const TEXT_TYPES = new Set(["text", "search", "email", "tel", "url"]);
/** A shown text field's value (never a password's), or "". */
function fieldValue(el: Element): string {
  if (el.tagName === "TEXTAREA") return (el as HTMLTextAreaElement).value;
  return el.tagName === "INPUT" && TEXT_TYPES.has((el as HTMLInputElement).type) ? (el as HTMLInputElement).value : "";
}

/**
 * Where a one-line field draws its value's [from, to), placed by its text-align and scroll, clipped to its content box;
 * a textarea's whole box (once per run). `g`: a canvas context reused across the answer.
 * shortcut: letter-spacing, text-transform and right-to-left text are not measured; upgrade if a site's hatch drifts.
 */
function fieldBox(el: Element, from: number, to: number, g: CanvasRenderingContext2D | null): Rect | null {
  const box = contentBox(el);
  // No canvas context (a GPU reset, canvas refused): the whole field is hatched, more than the value, never less.
  if (el.tagName === "TEXTAREA" || !g) return box;
  const cs = styleOf(el), value = (el as HTMLInputElement).value;
  g.font = cs.font;
  const all = g.measureText(value).width;
  const align = all >= box.width ? 0 : cs.textAlign === "center" ? (box.width - all) / 2 : cs.textAlign === "right" || cs.textAlign === "end" ? box.width - all : 0;
  const x = box.x + align - el.scrollLeft + g.measureText(value.slice(0, from)).width;
  const left = Math.max(box.x, x), right = Math.min(box.x + box.width, x + g.measureText(value.slice(from, to)).width);
  return right > left ? { ...box, x: left, width: right - left } : null;
}

/** An element's content box in its document's viewport, CSS px, transforms ignored (a frame's mapping is quadOf). */
function contentBox(el: Element): Rect {
  const r = el.getBoundingClientRect(), cs = styleOf(el);
  const x = r.x + el.clientLeft + parseFloat(cs.paddingLeft), y = r.y + el.clientTop + parseFloat(cs.paddingTop);
  return { x, y, width: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), height: el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) };
}

/** A frame element's content box as drawn in its document's viewport, transforms included, or null (not laid out). */
function quadOf(el: Element): FrameQuad | null {
  const q = (el as any).getBoxQuads?.({ box: "content" })?.[0];
  if (!q) return null;
  const { width, height } = contentBox(el);
  return { p1: [q.p1.x, q.p1.y], p2: [q.p2.x, q.p2.y], p4: [q.p4.x, q.p4.y], width, height };
}

/** The elements under (x, y), topmost first, those inside a shadow root (theirs first) before its host. */
function elementsAt(scope: Document | ShadowRoot, x: number, y: number): Element[] {
  return scope.elementsFromPoint(x, y).flatMap((el) => {
    // A shadow root's answer also lists its host's ancestors, retargeted: the caller has them.
    if (scope.nodeType === Node.DOCUMENT_FRAGMENT_NODE && el.getRootNode() !== scope) return [];
    const own = ownRoot(el);
    return own ? [...elementsAt(own, x, y), el] : [el];
  });
}

/**
 * What a click at (x, y) of `doc`'s viewport means: the first element under the point, through pointer-less layers,
 * whose own text node is rendered under the point and visible by piecesOf's rule; it is the smallest element holding
 * that text. Its frozen text is its subtree's visible text. A frame first under the point answers for itself (the
 * point mapped into its viewport through its quad, transforms included) if seen; an empty spot of a wrapper, text nobody sees there, or a painted
 * box over the text, picks nothing. Elements inside shadow roots are asked before their host.
 */
function hitAt(doc: Document, x: number, y: number): Hit {
  const range = doc.createRange();
  const under = (t: Text) => {
    range.selectNodeContents(t);
    return [...range.getClientRects()].some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
  };
  for (const el of elementsAt(doc, x, y)) {
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      if (!seen(el)) continue;
      const bc = (el as any).browsingContext;
      const quad = quadOf(el);
      const p = quad && toFrame(quad, x, y);
      if (!bc || !p) return null;
      return { frame: { browsingContextId: bc.id, x: p.x, y: p.y, quad } };
    }
    if (styleOf(el).pointerEvents === "none") continue;
    const texts = [...el.childNodes].filter((n): n is Text => n.nodeType === Node.TEXT_NODE && !!(n as Text).data.trim() && under(n as Text));
    const { nodes, pieces } = texts.length ? piecesOf(el) : { nodes: [], pieces: [] };
    // No visible text of its own under the point: a painted box hides what is under it, anything else is seen through.
    if (!texts.some((t) => nodes.includes(t) && !pieces[nodes.indexOf(t)]!.hidden)) {
      if (painted(el)) return null;
      continue;
    }
    // Frozen here: what the page does to the element after the pick never reaches the passport. Only what a person sees.
    return { text: collapse(joinPieces(pieces.filter((p) => !p.hidden)).text), rect: plain(el.getBoundingClientRect()) };
  }
  return null;
}

const actorOf = (wg: any): RessacHideParent | null => {
  try {
    return wg?.getActor("RessacHide") ?? null;
  } catch {
    return null; // not an http(s) document: no actor
  }
};

export class RessacHideParent extends JSWindowActorParent {
  // pickAt and hoverAt: test seams (e2e/hide-pick.e2e.ts), the layer asks `at` itself.
  /** The text a person points at in `browser`, in its top window's CSS px (frames followed): `{ text, rect, origin }` or null. */
  static pickAt(browser: any, x: number, y: number): Promise<{ text: string; rect: Rect; origin: string | null } | null> {
    return actorOf(browser.browsingContext?.currentWindowGlobal)?.at("pickAt", x, y) ?? Promise.resolve(null);
  }

  /** The outline under the point: `{ rect }` or null. */
  static async hoverAt(browser: any, x: number, y: number): Promise<{ rect: Rect } | null> {
    const r = await actorOf(browser.browsingContext?.currentWindowGlobal)?.at("hoverAt", x, y);
    return r ? { rect: r.rect } : null;
  }

  /** The quads that map frame `bc`'s viewport into its top window, innermost first (text-map.ts fromFrame, rectFromFrame). */
  static async quadsOf(bc: any): Promise<FrameQuad[] | null> {
    const quads: FrameQuad[] = [];
    for (let c = bc; c?.parent; c = c.parent) {
      const box: any = await actorOf(c.parent.currentWindowGlobal)?.sendQuery("frameBox", { browsingContextId: c.id }).catch(() => null);
      const q = boundedQuad(box?.quad);
      if (!q) return null;
      quads.push(q);
    }
    return quads;
  }

  /**
   * The TOP document's origin, from its WindowGlobal (never a child's word), without a container's suffix; null for a
   * null or opaque principal. A frame's answer names its top page: the site a hide adds is always the top page's.
   */
  get origin(): string | null {
    const p = this.browsingContext.top?.currentWindowGlobal?.documentPrincipal;
    return p?.isContentPrincipal ? p.originNoSuffix : null;
  }

  /** This document's answer at (x, y) of its viewport; a frame's is asked of that frame's actor and shifted back. */
  async at(kind: "pickAt" | "hoverAt", x: number, y: number): Promise<{ text: string; rect: Rect; origin: string | null } | null> {
    const r: any = await this.sendQuery(kind, { x, y }).catch(() => null);
    if (r?.frame) {
      const { browsingContextId: id, x: fx, y: fy } = r.frame;
      const quad = boundedQuad(r.frame.quad);
      if (!finite(fx, fy) || !quad) return null;
      // Only a frame of this document: a child cannot send the parent to another tab's frame.
      const child = this.browsingContext.children.find((c: any) => c.id === id);
      const sub = await actorOf(child?.currentWindowGlobal)?.at(kind, fx, fy);
      // Mapped back through the frame's quad (a transformed frame's text box is the box around it), clipped to the frame.
      const rect = sub && bounded(rectFromFrame(quad, sub.rect));
      return sub && rect ? { text: sub.text, rect, origin: this.origin } : null;
    }
    const rect = bounded(r?.rect);
    if (!rect) return null;
    if (kind === "hoverAt") return { text: "", rect, origin: null };
    if (typeof r.text !== "string" || !r.text) return null;
    return { text: r.text.slice(0, TEXT_MAX), rect, origin: this.origin };
  }

  /** The current selection of this document: `{ text, rect, origin }` (rect in its own viewport, origin the top's) or null. */
  async selection(): Promise<{ text: string; rect: Rect; origin: string | null } | null> {
    const r: any = await this.sendQuery("selection").catch(() => null);
    const rect = bounded(r?.rect);
    return rect && typeof r.text === "string" && r.text ? { text: r.text.slice(0, TEXT_MAX), rect, origin: this.origin } : null;
  }

  /**
   * Scrolls by (dx, dy) CSS px, at once, what is under (px, py) of this viewport: what a wheel over the armed viewfinder
   * does to the page. A frame under the point is asked in turn, the point mapped into it; a frame that cannot move (an
   * embed, or at its end) hands the scroll back to this document, from the frame element up. True when something moved.
   * shortcut: the delta is not mapped through a transformed frame (a rotated frame scrolls along its own axes); upgrade if a site needs it.
   */
  async scrollBy(dx: number, dy: number, px?: number, py?: number): Promise<boolean> {
    const r: any = await this.sendQuery("scrollBy", { x: dx, y: dy, px, py }).catch(() => null);
    if (!r?.frame) return r?.moved === true;
    if (finite(r.frame.x, r.frame.y)) {
      const child = this.browsingContext.children.find((c: any) => c.id === r.frame.browsingContextId);
      if (await actorOf(child?.currentWindowGlobal)?.scrollBy(dx, dy, r.frame.x, r.frame.y)) return true;
    }
    const again: any = await this.sendQuery("scrollBy", { x: dx, y: dy, px, py, noFrame: true }).catch(() => null);
    return again?.moved === true;
  }

  /** This document's visible text pieces; `rects` slices index into the last answer. */
  async pieces(o: { keep?: boolean } = {}): Promise<TextPiece[]> {
    const r: any = await this.sendQuery("pieces", { keep: o.keep !== false }).catch(() => null);
    const flag = (p: any, k: "field" | "hidden" | "pre" | "br") => (p[k] === true ? { [k]: true as const } : {});
    return Array.isArray(r?.pieces) ? r.pieces.filter((p: any) => typeof p?.text === "string" && typeof p.block === "boolean").map((p: any) => ({ text: p.text, block: p.block, ...flag(p, "field"), ...flag(p, "hidden"), ...flag(p, "pre"), ...flag(p, "br") })) : [];
  }

  /** Lets go of the last `pieces`' text nodes (the marks stopped). The actor may be gone already: nothing to free then. */
  forget(): void {
    try {
      this.sendAsyncMessage("forget");
    } catch {}
  }

  /** Each run's rects, in this document's viewport (a frame's: map them through quadsOf); null when a slice's node is gone or the answer is malformed (walk `pieces` again). */
  async rects(slices: { piece: number; from: number; to: number }[][]): Promise<(Rect & { field?: true })[][] | null> {
    const r: any = await this.sendQuery("rects", { slices }).catch(() => null);
    if (!Array.isArray(r?.rects) || r.gone !== false) return null;
    const one = (x: any) => {
      const b = bounded(x);
      return b && x.field === true ? { ...b, field: true as const } : b;
    };
    return r.rects.map((run: unknown) => (Array.isArray(run) ? run.map(one).filter((x): x is Rect => !!x) : []));
  }
}

export class RessacHideChild extends JSWindowActorChild {
  /** The text nodes (and fields) of the last `pieces`: `rects` slices index into them. */
  private nodes: (Text | Element)[] = [];

  private selection(): { text: string; rect: Rect } | null {
    const sel = this.contentWindow?.getSelection();
    const text = collapse(sel?.toString() ?? "");
    return sel && text && sel.rangeCount ? { text, rect: plain(sel.getRangeAt(0).getBoundingClientRect()) } : null;
  }

  /** Each run's slices measured with a detached Range (never the selection), in this viewport's CSS px; `gone`: a slice's node left the page. */
  private rects(slices: unknown): { rects: (Rect & { field?: true })[][]; gone: boolean } {
    if (!Array.isArray(slices)) return { rects: [], gone: false };
    const range = this.document.createRange();
    let g: CanvasRenderingContext2D | null | undefined;
    let gone = false;
    const rects = slices.map((run) =>
      (Array.isArray(run) ? run : []).flatMap((s: any) => {
        const node = this.nodes[s?.piece];
        if (!node?.isConnected) gone = true;
        if (!node?.isConnected || !Number.isInteger(s.from) || !Number.isInteger(s.to)) return [];
        if (node.nodeType === Node.ELEMENT_NODE) {
          if ((node as Element).tagName === "BR") return [];
          const r = fieldBox(node as Element, s.from, s.to, (g ??= this.document.createElement("canvas").getContext("2d")));
          const v = r && this.inView(node, r);
          return v ? [{ ...v, field: true as const }] : [];
        }
        const len = (node as Text).data.length;
        // A frame's own document needs its own range.
        const rg = node.ownerDocument === this.document ? range : node.ownerDocument!.createRange();
        rg.setStart(node, Math.min(Math.max(0, s.from), len));
        rg.setEnd(node, Math.min(Math.max(0, s.to), len));
        return [...rg.getClientRects()].filter((r) => r.width > 0).flatMap((r) => {
          const v = this.inView(node, plain(r));
          return v ? [v] : [];
        }) as (Rect & { field?: true })[];
      }),
    );
    return { rects, gone };
  }

  /** A rect of `node`'s document viewport in this one: a same-origin frame's mapped through each frame's quad, clipped to it. */
  private inView(node: Node, r: Rect): Rect | null {
    let out: Rect | null = r;
    for (let d = node.ownerDocument; out && d && d !== this.document; ) {
      const fe = d.defaultView?.frameElement;
      const q = fe && quadOf(fe);
      if (!fe || !q) return null;
      out = rectFromFrame(q, out);
      d = fe.ownerDocument;
    }
    return out && bounded(out);
  }

  didDestroy(): void {
    this.nodes = [];
  }

  receiveMessage(m: { name: string; data?: any }): unknown {
    const x = m.data?.x, y = m.data?.y;
    const at = typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y);
    switch (m.name) {
      case "pickAt":
        return at ? hitAt(this.document, x, y) : null;
      case "hoverAt": {
        const hit = at ? hitAt(this.document, x, y) : null;
        return hit && "rect" in hit ? { rect: hit.rect } : hit;
      }
      case "frameBox": {
        const el = [...this.document.querySelectorAll("iframe, frame")].find((f) => (f as any).browsingContext?.id === m.data?.browsingContextId);
        return el ? { ...contentBox(el), quad: quadOf(el) } : null;
      }
      case "selection":
        return this.selection();
      case "pieces": {
        const root = this.document.body ?? this.document.documentElement;
        const { nodes, pieces } = root ? piecesOf(root, true) : { nodes: [], pieces: [] };
        // keep false (a hide's ending reads the text only): no `rects` follows, so these nodes are not held.
        if (m.data?.keep !== false) this.nodes = nodes;
        return { pieces };
      }
      case "forget":
        this.nodes = [];
        return null;
      case "rects":
        return this.rects(m.data?.slices);
      case "scrollBy": {
        if (!at) return null;
        const px = m.data?.px, py = m.data?.py;
        // The element under the pointer, inside shadow roots: what a person's wheel would scroll first.
        let el = finite(px, py) ? this.document.elementFromPoint(px, py) : null;
        for (let r = el && ownRoot(el); r; r = el && ownRoot(el)) {
          const inner = r.elementFromPoint(px, py);
          if (!inner || inner === el || inner.getRootNode() !== r) break;
          el = inner;
        }
        // noFrame: the frame under the point could not move, so its element is where this document's scroll starts.
        if (m.data?.noFrame !== true && el && (el.tagName === "IFRAME" || el.tagName === "FRAME")) {
          const bc = (el as any).browsingContext, q = quadOf(el), p = q && toFrame(q, px, py);
          if (bc && p) return { frame: { browsingContextId: bc.id, x: p.x, y: p.y } };
        }
        // shortcut: a body that scrolls itself (html overflow hidden, body overflow auto) gets the viewport's scroll, a no-op; upgrade if a site needs it.
        const target = scrollTarget(el, x, y, (e) => ({ x: styleOf(e).overflowX, y: styleOf(e).overflowY }), parentOf, (e) => e === this.document.documentElement || e === this.document.body);
        const win = this.contentWindow;
        const pos = () => (target ? [target.scrollLeft, target.scrollTop] : [win?.scrollX, win?.scrollY]).join();
        const before = pos();
        // A plain scroll (the page sees a scroll, never a wheel event), bounded like a rect; "instant" moves it before pos() reads.
        (target ?? win)?.scrollBy({ left: Math.max(-RECT_MAX, Math.min(RECT_MAX, x)), top: Math.max(-RECT_MAX, Math.min(RECT_MAX, y)), behavior: "instant" });
        return { moved: pos() !== before };
      }
    }
    return null;
  }
}
