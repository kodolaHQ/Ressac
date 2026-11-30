import { ascii } from "../outflow/spelled.js";
import { numerals } from "./numerals.js";

export type Projection = { kind: "nfkc" | "percent" | "escapes" | "compact" | "gaps" | "digits" | "numerals" | "folded"; text: string; start: Int32Array; end: Int32Array };

/** Collects projected text with the original span of each UTF-16 unit. */
class Builder {
  text = "";
  private s: number[] = [];
  private e: number[] = [];
  push(str: string, start: number, end: number) {
    this.text += str;
    for (let i = 0; i < str.length; i++) (this.s.push(start), this.e.push(end));
  }
  done(kind: Projection["kind"]): Projection {
    return { kind, text: this.text, start: Int32Array.from(this.s), end: Int32Array.from(this.e) };
  }
}

const ESCAPES = /(?:%[0-9A-Fa-f]{2})+/g;
const UTF8 = new TextDecoder();
const ENCODER = new TextEncoder();
const DECODE_PASSES = 3;

const identity = (text: string): Projection => {
  const n = text.length;
  return { kind: "nfkc", text, start: Int32Array.from({ length: n }, (_, i) => i), end: Int32Array.from({ length: n }, (_, i) => i + 1) };
};

/** Bytes consumed by one U+FFFD of the decoder: the lead byte and the continuation bytes that follow it, or 3 for a real U+FFFD. */
function invalidLength(bytes: Uint8Array, pos: number): number {
  if (bytes[pos] === 0xef && bytes[pos + 1] === 0xbf && bytes[pos + 2] === 0xbd) return 3;
  const lead = bytes[pos]!;
  const want = lead >= 0xf0 && lead <= 0xf4 ? 4 : lead >= 0xe0 && lead < 0xf0 ? 3 : lead >= 0xc2 && lead < 0xe0 ? 2 : 1;
  let n = 1;
  while (n < want && (bytes[pos + n]! & 0xc0) === 0x80) n++;
  return n;
}

/** `src` normalized to NFKC per code point; spans compose through `src`. */
function nfkc(src: Projection): Projection {
  const b = new Builder();
  let i = 0;
  for (const ch of src.text) {
    b.push(ch.normalize("NFKC"), src.start[i]!, src.end[i + ch.length - 1]!);
    i += ch.length;
  }
  return b.done("nfkc");
}

/** `src` with its escapes decoded once. */
function percentPass(src: Projection): Projection {
  const b = new Builder();
  const text = src.text;
  let at = 0;
  const plain = (to: number) => {
    for (const ch of text.slice(at, to)) {
      b.push(ch, src.start[at]!, src.end[at + ch.length - 1]!);
      at += ch.length;
    }
  };
  for (const m of text.matchAll(ESCAPES)) {
    plain(m.index);
    const bytes = Uint8Array.from(m[0].matchAll(/%(..)/g), (x) => parseInt(x[1]!, 16));
    let pos = 0;
    for (const ch of UTF8.decode(bytes)) {
      const n = ch === "\ufffd" ? invalidLength(bytes, pos) : ENCODER.encode(ch).length;
      b.push(ch, src.start[at + pos * 3]!, src.end[at + (pos + n) * 3 - 1]!);
      pos += n;
    }
    at += m[0].length;
  }
  plain(text.length);
  return b.done("percent");
}

/** `src` percent-decoded until it stops changing, at most 3 times like `urlDecoded`, then normalized. */
function percent(text: string): Projection {
  let p = identity(text);
  for (let i = 0, d; i < DECODE_PASSES && (d = percentPass(p)).text !== p.text; i++) p = d;
  return { ...nfkc(p), kind: "percent" };
}

// JSON `\uXXXX` and `\/`, numeric HTML references. Named entities (`&eacute;`) are left out: textContent already decodes
// them, and raw HTML only reaches the agent through the dev tools, refused on a carrier tab.
const CODE_ESCAPES = /\\u([0-9A-Fa-f]{4})|\\\/|&#(?:([0-9]+)|[xX]([0-9A-Fa-f]+));/g;
const MAX_CODE_POINT = 0x10ffff;
const codePointOf = (m: RegExpMatchArray) => (m[1] ? parseInt(m[1], 16) : m[2] ? parseInt(m[2], 10) : m[3] ? parseInt(m[3], 16) : 0x2f);

/**
 * Whether `text` holds an escape the decoder changes: any `\uXXXX` or numeric reference up to U+10FFFF, and `\/` only
 * beside a digit (« 14\/03\/1990 »). A page whose only escapes are URL slashes (`https:\/\/`) pays no projection.
 */
function worthEscapes(text: string): boolean {
  if (!text.includes("\\") && !text.includes("&#")) return false;
  for (const m of text.matchAll(CODE_ESCAPES)) {
    if (m[0] !== "\\/") {
      if (codePointOf(m) <= MAX_CODE_POINT) return true;
    } else if (/\p{Nd}/u.test(text[m.index - 1] ?? "") || /\p{Nd}/u.test(text[m.index + 2] ?? "")) return true;
  }
  return false;
}

/** `src` with its JSON and numeric HTML escapes decoded once; each decoded unit spans its whole escape. */
function escapesPass(src: Projection): Projection {
  const b = new Builder();
  let at = 0;
  const plain = (to: number) => {
    for (; at < to; at++) b.push(src.text[at]!, src.start[at]!, src.end[at]!);
  };
  for (const m of src.text.matchAll(CODE_ESCAPES)) {
    const cp = codePointOf(m);
    if (cp > MAX_CODE_POINT) continue;
    plain(m.index);
    // A `\u` is one UTF-16 unit: a surrogate pair's halves each keep their own escape, and nfkc joins their spans.
    b.push(m[1] ? String.fromCharCode(cp) : String.fromCodePoint(cp), src.start[at]!, src.end[at + m[0].length - 1]!);
    at += m[0].length;
  }
  plain(src.text.length);
  return b.done("escapes");
}

/** `text` with its JSON and numeric HTML escapes decoded until it stops changing, at most 3 times, then normalized. */
function escapes(text: string): Projection {
  let p = identity(text);
  for (let i = 0, d; i < DECODE_PASSES && (d = escapesPass(p)).text !== p.text; i++) p = d;
  return { ...nfkc(p), kind: "escapes" };
}

/** The digits of `src` (already NFKC), digits of any script read as ASCII. */
function digits(src: Projection): Projection {
  const b = new Builder();
  let i = 0;
  for (const ch of src.text) {
    if (/\p{Nd}/u.test(ch)) b.push(ascii(ch), src.start[i]!, src.end[i + ch.length - 1]!);
    i += ch.length;
  }
  return b.done("digits");
}

/** The numeral runs of `src.text` as a projection, spans mapped back through `src`. */
function numeralsProjection(src: Projection): Projection | undefined {
  const runs = numerals(src.text).map((r) => ({ digits: r.digits, span: originalSpan(src, r.start, r.end) }));
  if (!runs.length) return undefined;
  const b = new Builder();
  runs.forEach((r, i) => {
    if (i) b.push(" ", runs[i - 1]!.span[1], r.span[0]);
    b.push(r.digits, ...r.span);
  });
  return b.done("numerals");
}

/** `src` with each match of `re` replaced by `by`, else its first group (or nothing); the kept char spans the whole match. */
function rewrite(src: Projection, re: RegExp, by?: string): Projection {
  const b = new Builder();
  let at = 0;
  for (const m of src.text.matchAll(re)) {
    for (; at < m.index; at++) b.push(src.text[at]!, src.start[at]!, src.end[at]!);
    const kept = by ?? m[1];
    if (kept) b.push(kept, src.start[at]!, src.end[at + m[0].length - 1]!);
    at += m[0].length;
  }
  for (; at < src.text.length; at++) b.push(src.text[at]!, src.start[at]!, src.end[at]!);
  return b.done("compact");
}

const IGNORABLES = /\p{Default_Ignorable_Code_Point}+/gu;
const DIGIT_GAP = /(?<=\d)\p{Default_Ignorable_Code_Point}+(?=\d)/gu;
const SPACED_SEP = /(?<=[\p{L}\p{N}])[ \t]+([-/_])[ \t]+(?=[\p{L}\p{N}])/gu;
/**
 * `src` (already NFKC) without invisible characters and with spaced separators tightened (« 4111 - 1111 » → « 4111-1111 »),
 * or none when that changes nothing. Mailers put U+200B or a soft hyphen between digits to stop auto-linking. When one sits
 * between two digits, a second projection reads it as a space: « 4111 1111\u200b1111 1111 » is a card grouped 4-4-4-4.
 */
function compact(src: Projection): Projection[] {
  if (src.text.search(IGNORABLES) < 0 && src.text.search(SPACED_SEP) < 0) return [];
  const out = [rewrite(rewrite(src, IGNORABLES), SPACED_SEP)];
  if (src.text.search(DIGIT_GAP) >= 0) out.push(rewrite(rewrite(rewrite(src, DIGIT_GAP, " "), IGNORABLES), SPACED_SEP));
  return out;
}

// A tab, a line break or several spaces between two letters or digits: how a table's cells or a form's boxes come out
// of a page's text (« FR76\t3000\t6000 »). Only checksummed numbers are read through it (detectors.ts).
// One way to split a run, so a long run of tabs costs a linear pass (two optional classes around one made it quadratic).
const GAP_RUN = /(?<=[\p{L}\p{N}])(?:[ \t\r\n]{2,}|[\t\r\n])(?=[\p{L}\p{N}])/gu;
/** `src` with each such gap made one space, when it has any. Not in `projections()`: the passport must not join two lines. */
export const gaps = (src: Projection): Projection[] => (src.text.search(GAP_RUN) < 0 ? [] : [{ ...rewrite(src, GAP_RUN, " "), kind: "gaps" }]);

const PERCENT = /%[0-9A-Fa-f]{2}/;

/**
 * Percent and JSON/HTML escapes mixed (« %5Cu00e9 », « &#37;41 »): both decodings in turn until the text stops changing,
 * at most 3 rounds, then normalized; none when one decoding alone already reads it all.
 */
function mixed(text: string, percentText: string | undefined, escapesText: string | undefined): Projection | undefined {
  if (!(percentText !== undefined && worthEscapes(percentText)) && !(escapesText !== undefined && PERCENT.test(escapesText))) return undefined;
  let p = identity(text);
  for (let i = 0; i < DECODE_PASSES; i++) {
    const d = escapesPass(percentPass(p));
    if (d.text === p.text) break;
    p = d;
  }
  return { ...nfkc(p), kind: "escapes" };
}

/** The decoded views of `text`: nfkc always; percent, escapes and both mixed when they apply. */
function decodedViews(text: string): Projection[] {
  const out = [nfkc(identity(text))];
  const p = PERCENT.test(text) ? percent(text) : undefined;
  const e = worthEscapes(text) ? escapes(text) : undefined;
  const m = mixed(text, p?.text, e?.text);
  for (const v of [p, e, m]) if (v) out.push(v);
  return out;
}

/** Text projections the detectors scan: always nfkc and digits; percent, escapes, compact and numerals when they apply. */
export function projections(text: string): Projection[] {
  const [n, ...more] = decodedViews(text);
  const out = [n!, digits(n!)];
  const srcs = [identity(text)];
  const decoded = [n!];
  for (const p of more) {
    out.push(p, digits(p));
    srcs.push(p);
    decoded.push(p);
  }
  for (const p of decoded) {
    out.push(...compact(p));
  }
  for (const src of srcs) {
    const np = numeralsProjection(src);
    if (np) out.push(np);
  }
  return out;
}

const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;
// One code point of an NFKC text, folded (design § 6.2 steps 2-4): ignorables dropped, marks dropped, lower case, ligatures spelled out.
// Known limit: an ignorable used as the only word separator (« Camille\u200bAubrac ») joins the two words, so no form matches.
// Cyrillic and Greek letters drawn like Latin ones, read as those (a homoglyph « Cаmille » with a Cyrillic « а »). Genuine
// Cyrillic or Greek text folds to Latin nonsense here, which only the passport's forms are compared with.
const LOOKALIKE_FROM = "аеорсухіјѕԁһӏАВЕКМНОРСТУХІЈЅαικνορτυχΑΒΕΖΗΙΚΜΝΟΡΤΥΧ";
const LOOKALIKE_TO = "aeopcyxijsdhlabekmhopctyxijsaikvoptuxabezhikmnoptyx";
const LOOKALIKES = new Map([...LOOKALIKE_FROM].map((c, i) => [c, LOOKALIKE_TO[i]!] as const));
const foldSlow = (ch: string) =>
  IGNORABLE.test(ch)
    ? ""
    : (LOOKALIKES.get(ch) ?? ch).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/ß/g, "ss");
// Memoized: a page repeats few distinct characters, and the folded projection runs on every sources read (design § 6.7).
const FOLDED_CHARS = new Map<string, string>();
const MAX_FOLDED_CHARS = 4096;
const foldChar = (ch: string) => {
  let f = FOLDED_CHARS.get(ch);
  if (f === undefined) {
    f = foldSlow(ch);
    if (FOLDED_CHARS.size < MAX_FOLDED_CHARS) FOLDED_CHARS.set(ch, f);
  }
  return f;
};

/** `src` (already NFKC) folded: each run of chars that are neither letter nor digit becomes one space, none at the ends. */
function foldedOf(src: Projection): Projection {
  const b = new Builder();
  let i = 0;
  let gap: [number, number] | null = null;
  for (const ch of src.text) {
    const [s, e] = [src.start[i]!, src.end[i + ch.length - 1]!];
    i += ch.length;
    for (const c of foldChar(ch)) {
      if (!WORD_CHAR.test(c)) gap = gap ? [gap[0], e] : [s, e];
      else {
        if (gap && b.text) b.push(" ", ...gap);
        gap = null;
        b.push(c, s, e);
      }
    }
  }
  return b.done("folded");
}

/** `s` folded for the passport (design § 6.2): the same folding as `foldedProjections`, so a form and a text compare. */
export function foldWords(s: string): string {
  return foldedOf(nfkc(identity(s))).text;
}

/**
 * The folded projections the passport is searched in (sources zone only): of nfkc, and of percent and escapes when present.
 * `built`: `projections(text)`, when the caller has it, so nfkc and percent are not built twice.
 */
export function foldedProjections(text: string, built?: Projection[]): Projection[] {
  const srcs = built?.filter((p) => p.kind === "nfkc" || p.kind === "percent" || p.kind === "escapes") ?? decodedViews(text);
  return srcs.flatMap((src) => {
    const j = joined(src);
    return j ? [foldedOf(src), foldedOf(j)] : [foldedOf(src)];
  });
}

// Letters spaced one by one (« C a m i l l e », 3 letters or more), and a word cut by a hyphen at a line's end (« Au-⏎brac »).
const SPACED_LETTERS = /(?<![\p{L}\p{M}])\p{L}(?: \p{L}(?![\p{L}\p{M}])){2,}/gu;
const LINE_END_HYPHEN = /(?<=\p{L})[ \t]*-[ \t]*\r?\n[ \t]*(?=\p{L})/gu;

/**
 * `src` with spaced letters glued and line-end hyphens dropped, or none when it has neither. A second view, never
 * instead of `src`: « Jean-⏎Pierre » must still read « jean pierre ».
 */
function joined(src: Projection): Projection | undefined {
  if (src.text.search(SPACED_LETTERS) < 0 && src.text.search(LINE_END_HYPHEN) < 0) return undefined;
  const b = new Builder();
  const t = src.text;
  const cuts = [...t.matchAll(SPACED_LETTERS), ...t.matchAll(LINE_END_HYPHEN)].sort((x, y) => x.index - y.index);
  let at = 0;
  for (const m of cuts) {
    if (m.index < at) continue;
    for (; at < m.index; at++) b.push(t[at]!, src.start[at]!, src.end[at]!);
    // A spaced run keeps its letters, a line-end hyphen nothing.
    for (const end = m.index + m[0].length; at < end; at++) if (t[at] !== " " && !/\n|-/.test(m[0])) b.push(t[at]!, src.start[at]!, src.end[at]!);
  }
  for (; at < t.length; at++) b.push(t[at]!, src.start[at]!, src.end[at]!);
  return b.done(src.kind);
}

/** The span in the original string of projected chars `[from, to)`. */
export function originalSpan(p: Projection, from: number, to: number): [number, number] {
  return [p.start[from]!, p.end[to - 1]!];
}
