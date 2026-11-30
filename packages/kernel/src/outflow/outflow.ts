import { domainToUnicode } from "node:url";
import { say } from "../i18n.js";
import { LABELS } from "../mask/table.js";
import { numberWord } from "../mask/numerals.js";
import { DIGIT_WORDS } from "./digit-words.js";
import { PUBLIC_SUFFIXES } from "./public-suffixes.js";
import { digitWord, fold, rewrite, spelled } from "./spelled.js";
import { findSecrets, mask, opaque, plain, SHORT_ID, shortIdentifier, urlDecoded, variants, type SecretKind } from "./detect.js";

export interface OutflowHit {
  kind: SecretKind | "email" | "phone" | "digits" | "token" | "series" | "clicks" | "name";
  masked: string;
  source?: string;
}

/** Each kind as the user reads it in a pause or a refusal, in their language. */
export const outflowLabel = (locale: string, kind: OutflowHit["kind"]): string => say(locale, `kernel-outflow-kind-${kind}`);

interface Item {
  kind: OutflowHit["kind"];
  value: string;
  norm: string;
  source: string;
  /** Where it was read: `<tab>\n<origin>` per read (empty parts when unknown), so a check can leave out a tab's own reads. */
  from: Set<string>;
  group: Group;
  /** Its pieces in `shingles`. */
  size: number;
}

type Group = "digits" | "token" | "phone" | "email" | "secret";
// Lowest value first: digits and tokens fill ordinary pages, secrets are rare and worth the most. A group's weight
// divides its share when the window picks what to evict.
const GROUPS: readonly Group[] = ["digits", "token", "phone", "email", "secret"];
const WEIGHT: Record<Group, number> = { digits: 1, token: 1, phone: 2, email: 2, secret: 4 };
const groupOf = (kind: Item["kind"]): Group => (GROUPS.includes(kind as Group) ? (kind as Group) : "secret");
/** Items of one group, oldest first, with their pieces. */
type Slot = { items: Set<Item>; pieces: number };
const slotOf = (m: Map<Group, Slot>, g: Group): Slot => m.get(g) ?? m.set(g, { items: new Set(), pieces: 0 }).get(g)!;

/** A tab and its origin: a check for a script on that tab leaves out what was read there (`check`'s `except`). */
export type ReadPlace = { tab?: string; origin?: string | null };
const placeKey = (p: ReadPlace = {}) => `${p.tab ?? ""}\n${p.origin ?? ""}`;
// Bounds an item's places: past it, an item counts as read on an unknown place, so as read elsewhere for every tab.
const PLACES_MAX = 8;

interface Win {
  /** Read items by normalised form, oldest first. */
  read: Map<string, Item>;
  /**
   * Piece → items containing it: 6-char pieces of digit items, 8-char pieces of the others, short items whole. Most
   * pieces belong to one item, stored bare: a Set per piece cost three times the memory.
   */
  shingles: Map<string, Item | Set<Item>>;
  /** Pieces in `shingles`, counted per item. */
  pieces: number;
  /** The read items per group, for eviction by value. */
  groups: Map<Group, Slot>;
  /** Lengths of the short items indexed whole, with their count. */
  shortLengths: Map<number, number>;
  /** Whole addresses seen in reads, normalised, oldest first: opening one is following a link, not composing. */
  urls: Set<string>;
  typedItems: Set<string>;
  /** Normalised submitted messages, newest last. */
  typedText: string;
  /** Submitted messages as words (lowercased, single spaces), newest last: a series part is exempt only as whole words. */
  typedWords: string;
  /** The message being composed, pasted text included. */
  buffer: string;
  /** Per character of `buffer`: "t" typed by the user, "p" pasted (not theirs: a paste may come from anywhere). */
  origin: string;
  paste: boolean;
  /** The text of a bracketed paste not flagged as one (its chunks cut anywhere), read whole at its end marker. */
  pasteText: string;
  /** Start of an escape sequence cut at the end of the previous chunk. */
  carry: string;
  /** A private read happened (even one with no item): searches from then on are kept to judge them as a series. */
  privateRead: boolean;
  /** Searches that went to the engine, lowercased with spaces collapsed, oldest first. */
  sent: string[];
  /** Per site (`clickSite`), the one-character pieces of the links followed there since the private read (`clickPiece`),
   *  oldest first; sites in order of last use. */
  clicks: Map<string, string[]>;
  /** Addresses of the links shown to the agent with their piece (`""`: a label that is none), newest last: a link opened
   *  by its address (`open_tab`, `navigate {url}`, `read_pages`) keeps the label it was shown with. */
  labels: Map<string, string>;
  /** The one-character pieces `labels` evicted, by a digest of their address: a page padded with links cannot free a grid. */
  pieceDigests: Map<number, string>;
  /** Folded words read in the user's sources → where (`shownWords`), oldest first. */
  sourceWords: Map<string, string>;
  /** Folded words the agent was shown on the web, oldest first. */
  webWords: Set<string>;
  /** Source words the agent sent out itself (a search): a page showing them afterwards does not make them public. */
  sentWords: Set<string>;
}

// Memory follows the indexed pieces: measured 6.6 MB of heap for 45 000 distinct pieces (Node 22, 32-character
// tokens), 8.8 MB per window with the addresses and labels full; kept across conversations, so sized for 8 GB Macs.
const READ_MAX = 6000;
const PIECES_MAX = 45_000;
// Bounds one long item's share of the index; a long secret is still caught whole by rule 1.
const ITEM_PIECES_MAX = 256;
// One read keeps its last items: per kind 2 000 items or 14 000 pieces, half the window in all, its lowest kind dropped
// first. Padding before an item never hides it, padding after it needs that much of its own kind, and one read never
// flushes more than half the window. Past the window, the oldest item goes from the group with the largest weighted
// share: ordinary pages (numbers, ids) push out their own kind, not a secret, e-mail or phone read earlier.
// shortcut: an item still goes after a window's share of later items of its own kind; a longer memory needs more heap.
const READ_KIND_MAX = 2000;
const READ_KIND_PIECES_MAX = 14_000;
const TYPED_ITEMS_MAX = 5000;
const TYPED_MAX = 64 * 1024;
const CARRY_MAX = 4096;
// shortcut: a paste longer than this is read in 64 KiB parts, so a value cut at a part's end is two pieces; raise it if
// pastes that long carry values.
const PASTE_MAX = 64 * 1024;
// Addresses over 500 characters are refused by the tools, so they are not kept: 2 000 measured at 1.2 MB.
const URLS_MAX = 2000;
const URL_LENGTH_MAX = 500;
// A series long enough to spell a code takes a few searches; the oldest of 20 is far past any split value, and
// comparing a query with 20 kept ones stays linear in its length.
const SERIES_MAX = 20;
// Sites whose followed pieces are kept, the least recently used dropped: a grid's site is the one the agent keeps going to.
// 256 sites of 20 one-character pieces measured at 0.5 MB (Node 22); a page would need 256 followed sites between two pieces.
const CLICK_SITES_MAX = 256;
// How many of a site's last pieces the pager shape judges: a 6-character code fits, and an old step stops carding.
const PAGER_SPAN = 8;
// Labels of the links shown, by address: 40 per read, so the last 50 reads; under 1 MB with addresses up to 500 characters.
const LABELS_MAX = 2000;
// One-character pieces kept past LABELS_MAX by a 53-bit digest of their address: 20 000 measured at 1.4 MB (Node 22), the
// last 500 reads of 40 grid links; a collision only gives an unrelated link a piece (a card, never a miss).
const PIECE_DIGESTS_MAX = 20_000;
// A query is kept up to 500 characters: longer is prose, not a frame around a code.
const SENT_LENGTH_MAX = 500;
// Words of 4+ letters shown to the agent, folded, and adjacent pairs joined: read in the user's sources (with where) and
// seen on the web; the source words the agent sent out itself. 2.2 MB measured per window with both full (12-letter words,
// Node 22); oldest go first.
// shortcut: a source word read before 20 000 newer ones is forgotten (no red line); a longer memory needs more heap.
const SOURCE_WORDS_MAX = 20_000;
const WEB_WORDS_MAX = 10_000;
const SENT_WORDS_MAX = 2000;
const DIGIT_CHUNK = 6;
const TEXT_CHUNK = 8;

// Left boundary and bounded parts: without them a long run of local-part characters is matched from every position.
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g;
const PHONE = /(?<!\d)0[1-9](?:[ .-]?\d{2}){4}(?!\d)|\+[1-9](?:[ .-]?\d){7,14}(?!\d)/g;
const DIGITS = /\d+(?:[ .-]\d+)*/g;
const TOKEN = /[A-Za-z0-9_-]{12,}/g;
// Dates are public, and pages are full of them: YYYY-MM-DD, YYYYMMDD, DD.MM.YYYY (DD/MM/YYYY never forms one run).
const [Y, M, D, S] = ["(?:19|20)\\d{2}", "(?:0[1-9]|1[0-2])", "(?:0[1-9]|[12]\\d|3[01])", "[ .-]"];
const DATE = new RegExp(`^(?:${Y}${S}?${M}${S}?${D}|${D}${S}${M}${S}${Y})$`);
// A date (or year-month) at the start of a run, as in "2024-11-19 12:30", is cut off and the rest judged alone.
const DATE_PREFIX = new RegExp(`^(?:${Y}${S}${M}(?:${S}${D})?|${D}${S}${M}${S}${Y})(?=${S}|$)`);
const GLUED_DATE = new RegExp(`^(?:${Y}${M}${D}|${D}${M}${Y})$`);

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;
/** An address as compared for « read whole »: scheme and host lowercased, percent-decoded, no trailing slash. */
function sameAddress(raw: string): string | undefined {
  try {
    const href = new URL(raw).href;
    let decoded = href;
    try {
      decoded = decodeURI(href);
    } catch {
      // A stray % stays as written.
    }
    return decoded.replace(/\/$/, "");
  } catch {
    return undefined;
  }
}

/** Lowercase letters and digits only (plus `@`, which splits an e-mail): any separator can re-space a number. */
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}@]/gu, "");
/** `norm` per line: typed text on both sides of a paste (or of a line break) never joins into one value. */
const normLines = (s: string) => s.split("\n").map(norm).join("\n");
/** Like `norm` but keeps `/`, to tell a match inside a path segment from one glued across segments. */
const softNorm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}@/]/gu, "");

/** Distinctive items in `text`, each normalised form once: secrets first, then the others in text order. */
function extract(raw: string): Omit<Item, "source" | "from" | "group" | "size">[] {
  const text = plain(raw);
  const others: { at: number; kind: Item["kind"]; value: string }[] = [];
  for (const m of text.matchAll(EMAIL)) others.push({ at: m.index, kind: "email", value: m[0] });
  for (const m of text.matchAll(PHONE)) others.push({ at: m.index, kind: "phone", value: m[0].replace(/\D/g, "") });
  for (const m of text.matchAll(DIGITS)) {
    // A run glued to letters on both sides that starts with one digit (i9-13900KF) or is spaced is a model name: the
    // short-ID rule judges its parts. AB12-3456CD keeps its digits item.
    if (/^\d[ .-]|\d \d/.test(m[0]) && /\p{L}/u.test(text[m.index - 1] ?? "") && /\p{L}/u.test(text[m.index + m[0].length] ?? "")) continue;
    let run = m[0];
    for (let date; (date = DATE_PREFIX.exec(run)); ) run = run.slice(date[0].length + 1);
    if (run.replace(/\D/g, "").length >= DIGIT_CHUNK && !DATE.test(run))
      others.push({ at: m.index, kind: "digits", value: run.replace(/\D/g, "") });
  }
  for (const m of text.matchAll(TOKEN)) {
    // Judged without its word parts: a slug with a model name in it (air-m5-announcement) is not an identifier.
    const o = opaque(m[0]);
    if (o.length >= TEXT_CHUNK && /[a-z]/i.test(o) && /\d/.test(o)) others.push({ at: m.index, kind: "token", value: m[0] });
  }
  for (const m of text.matchAll(SHORT_ID)) {
    // B3: BX2291KQ7 and 4827B are identifiers; letters-then-digits (RTX4090, iPhone15) are public model names.
    if (shortIdentifier(m[0])) others.push({ at: m.index, kind: "token", value: m[0] });
  }
  others.sort((a, b) => a.at - b.at);
  const found = [...findSecrets(text), ...others].map(({ kind, value }) => ({ kind, value, norm: norm(value) }));
  const seen = new Set<string>();
  return found.filter((i) => i.norm && !seen.has(i.norm) && !!seen.add(i.norm));
}

const chunkSize = (norm: string) => (/^\d+$/.test(norm) ? DIGIT_CHUNK : TEXT_CHUNK);

function* pieces(norm: string, size: number) {
  for (let i = 0; i + size <= norm.length; i++) yield norm.slice(i, i + size);
}

const alternations = (piece: string) => piece.match(/\p{L}(?=\p{N})|\p{N}(?=\p{L})/gu)?.length ?? 0;

/** The pieces of a read item that may reveal it on their own, each once; a shorter item is its own piece. */
function* indexed(item: Pick<Item, "kind" | "norm">) {
  const size = chunkSize(item.norm);
  if (item.norm.length < size) {
    yield item.norm;
    return;
  }
  const at = item.norm.indexOf("@");
  // A piece made mostly of an e-mail's domain matches every address there, and the domain's own site.
  const lastStart = item.kind === "email" ? at - Math.min(4, at) : Infinity;
  let i = 0;
  const seen = new Set<string>();
  for (const p of pieces(item.norm, size)) {
    if (i++ > lastStart || seen.size >= ITEM_PIECES_MAX) break;
    // A word glued to a number (release2024) has one letter/digit switch; a random token's piece has more. A short ID
    // whole (INV20391) was already judged by PUBLIC_SHORT, so it is kept; its pieces (cmd20240, 20240315) are not.
    if (item.kind === "token" && p !== item.norm && alternations(p) < 2) continue;
    if (seen.has(p)) continue;
    seen.add(p);
    yield p;
  }
}

/**
 * What the agent read from private sources and what the user typed, per window, in memory only, so a search or an
 * address that carries private data out can be caught.
 */
export class Outflow {
  private wins = new Map<string, Win>();

  /** `locale`: the language a paste's source is named in, in a pause. */
  constructor(private locale: () => string = () => "en") {}

  private win(id: string): Win {
    let w = this.wins.get(id);
    if (!w) {
      w = {
        read: new Map(),
        shingles: new Map(),
        pieces: 0,
        groups: new Map(),
        shortLengths: new Map(),
        urls: new Set(),
        typedItems: new Set(),
        typedText: "",
        typedWords: "",
        buffer: "",
        origin: "",
        paste: false,
        pasteText: "",
        carry: "",
        privateRead: false,
        sent: [],
        clicks: new Map(),
        labels: new Map(),
        pieceDigests: new Map(),
        sourceWords: new Map(),
        webWords: new Set(),
        sentWords: new Set(),
      };
      this.wins.set(id, w);
    }
    return w;
  }

  /**
   * `links`: the text shows the user's own links (history, bookmarks, tab list, a tab of theirs), so its addresses may
   * be followed. Never for a tool whose output the agent writes (run_js, a widget, a site memory): it would write an
   * address there, then open it unflagged. A list: only these addresses may be followed (the text's are not harvested).
   * `shown`: the text as the agent got it, where the items are taken (a value it saw only as a label is no item: a
   * pause on a guess of it would confirm the guess); `text` still gives the addresses.
   */
  read(win: string, text: string, source: string, links: boolean | readonly string[] = false, shown = text, place?: ReadPlace): void {
    const w = this.win(win);
    w.privateRead = true;
    // Punctuation of the sentence around it is not part of the address.
    const found = Array.isArray(links) ? links : links ? [...text.matchAll(URL_IN_TEXT)].map((m) => m[0].replace(/[).,;:!?»\]]+$/, "")) : [];
    for (const raw of found) {
      const url = raw.length <= URL_LENGTH_MAX + 8 ? sameAddress(raw) : undefined;
      if (!url || url.length > URL_LENGTH_MAX) continue;
      w.urls.delete(url);
      w.urls.add(url);
      if (w.urls.size > URLS_MAX) w.urls.delete(w.urls.values().next().value!);
    }
    // This read's items, per group and in all.
    const mine = new Map<Group, Slot>();
    const all: Slot = { items: new Set(), pieces: 0 };
    const forgetMine = (item: Item) => {
      const own = slotOf(mine, item.group);
      own.items.delete(item);
      own.pieces -= item.size;
      all.items.delete(item);
      all.pieces -= item.size;
      this.drop(w, item);
    };
    for (const found of extract(shown)) {
      const known = w.read.get(found.norm);
      if (known) {
        // Re-read: refresh its age and source, keep its index entries.
        w.read.delete(found.norm);
        known.source = source;
        known.from.add(known.from.size < PLACES_MAX ? placeKey(place) : "\n");
        w.read.set(found.norm, known);
        const slot = slotOf(w.groups, known.group);
        slot.items.delete(known);
        slot.items.add(known);
        continue;
      }
      const group = groupOf(found.kind);
      const ps = [...indexed(found)];
      const item: Item = { ...found, source, from: new Set([placeKey(place)]), group, size: ps.length };
      const own = slotOf(mine, group);
      while (own.items.size && (own.items.size >= READ_KIND_MAX || own.pieces + ps.length > READ_KIND_PIECES_MAX))
        forgetMine(own.items.values().next().value!);
      while (all.items.size && (all.items.size >= READ_MAX / 2 || all.pieces + ps.length > PIECES_MAX / 2))
        forgetMine(slotOf(mine, GROUPS.find((g) => mine.get(g)?.items.size)!).items.values().next().value!);
      own.items.add(item);
      own.pieces += ps.length;
      all.items.add(item);
      all.pieces += ps.length;
      w.pieces += ps.length;
      w.read.set(item.norm, item);
      const slot = slotOf(w.groups, group);
      slot.items.add(item);
      slot.pieces += ps.length;
      this.countShort(w, item, 1);
      for (const p of ps) {
        const at = w.shingles.get(p);
        if (!at) w.shingles.set(p, item);
        else if (at instanceof Set) at.add(item);
        else if (at !== item) w.shingles.set(p, new Set([at, item]));
      }
      while (w.read.size > READ_MAX || w.pieces > PIECES_MAX) this.drop(w, this.victim(w, all.items));
    }
  }

  /** The oldest earlier-read item of the group with the largest weighted share; this read holds at most half the window. */
  private victim(w: Win, mine: Set<Item>): Item {
    let best: { item: Item; share: number } | undefined;
    for (const g of GROUPS) {
      const slot = w.groups.get(g);
      const oldest = slot?.items.values().next().value;
      if (!oldest || mine.has(oldest)) continue;
      const share = Math.max(slot!.items.size / READ_MAX, slot!.pieces / PIECES_MAX) / WEIGHT[g];
      if (!best || share > best.share) best = { item: oldest, share };
    }
    return best?.item ?? [...w.read.values()].find((i) => !mine.has(i)) ?? w.read.values().next().value!;
  }

  private drop(w: Win, item: Item): void {
    w.read.delete(item.norm);
    const slot = slotOf(w.groups, item.group);
    slot.items.delete(item);
    slot.pieces -= item.size;
    this.countShort(w, item, -1);
    for (const p of indexed(item)) {
      w.pieces--;
      const at = w.shingles.get(p);
      if (at === item) w.shingles.delete(p);
      else if (at instanceof Set && at.delete(item) && at.size === 1) w.shingles.set(p, at.values().next().value!);
    }
  }

  private countShort(w: Win, item: Item, delta: number): void {
    const n = item.norm.length;
    if (n >= chunkSize(item.norm)) return;
    const count = (w.shortLengths.get(n) ?? 0) + delta;
    if (count) w.shortLengths.set(n, count);
    else w.shortLengths.delete(n);
  }

  /** `pasted`: the whole of `data` is a paste (as text inside `\x1b[200~`…`\x1b[201~` is). */
  typed(win: string, data: string, o?: { pasted?: boolean }): void {
    const w = this.win(win);
    const add = (c: string) => {
      w.buffer += c;
      w.origin += w.paste || o?.pasted ? "p" : "t";
      if (w.paste && !o?.pasted && (w.pasteText += c).length >= PASTE_MAX) this.readPaste(win, w);
    };
    // A flagged paste is all pasted, whatever markers it holds: it never leaves the paste state or a cut escape to the
    // next keystrokes, nor takes theirs.
    const before = { paste: w.paste, carry: w.carry };
    const s = o?.pasted ? data : w.carry + data;
    w.carry = "";
    for (let i = 0; i < s.length; ) {
      const c = s[i]!;
      if (c === "\x1b") {
        const end = escapeEnd(s, i);
        if (end === undefined) {
          // An escape never closed would otherwise grow without bound.
          w.carry = s.length - i > CARRY_MAX ? "" : s.slice(i);
          break;
        }
        const seq = s.slice(i, end);
        if (seq === "\x1b[200~") w.paste = true;
        else if (seq === "\x1b[201~") {
          w.paste = false;
          if (!o?.pasted) this.readPaste(win, w);
        }
        i = end;
        continue;
      }
      i++;
      if (c === "\r" && !w.paste && !o?.pasted) this.submit(w);
      else if (c === "\r" || c === "\n") add("\n");
      else if (c === "\x7f" || c === "\b") {
        const n = /[\s\S]$/u.exec(w.buffer)?.[0].length ?? 0;
        w.buffer = w.buffer.slice(0, w.buffer.length - n);
        w.origin = w.origin.slice(0, w.origin.length - n);
      } else if (c === "\x03" || c === "\x15") w.buffer = w.origin = "";
      else if (c >= " " || c === "\t") add(c);
    }
    // A paste is a private read too (rule 2): a value that reaches the agent only through it is caught by more than its
    // shape. Labels blanked: what masking hid is no item.
    if (o?.pasted) {
      Object.assign(w, before);
      this.read(win, data.replace(/\x1b\[20[01]~/g, "").replace(LABELS, " "), say(this.locale(), "kernel-outflow-source-paste"));
    }
    w.buffer = w.buffer.slice(-TYPED_MAX);
    w.origin = w.origin.slice(-TYPED_MAX);
  }

  /** A bracketed paste's text gathered across chunks, read once as a private read (rule 2), labels blanked. */
  private readPaste(win: string, w: Win): void {
    const text = w.pasteText;
    w.pasteText = "";
    if (text) this.read(win, text.replace(LABELS, " "), say(this.locale(), "kernel-outflow-source-paste"));
  }

  /** What the user typed of the message being composed, each pasted run replaced by "\n" (never joins typed text). */
  private own(w: Win): string {
    let out = "";
    for (let i = 0; i < w.buffer.length; i++)
      if (w.origin[i] === "t") out += w.buffer[i];
      else if (i === 0 || w.origin[i - 1] === "t") out += "\n";
    return out;
  }

  private submit(w: Win): void {
    const message = this.own(w).trim();
    w.buffer = w.origin = "";
    if (!message) return;
    w.typedText = (w.typedText + "\n" + normLines(message)).slice(-TYPED_MAX);
    // Messages apart by " \n ": an exemption never spans two messages (« chambre 3 », « 8 personnes »).
    w.typedWords = (w.typedWords + " \n " + words(message)).slice(-TYPED_MAX);
    for (const item of extract(message)) {
      w.typedItems.delete(item.norm);
      w.typedItems.add(item.norm);
    }
    for (const old of w.typedItems) {
      if (w.typedItems.size <= TYPED_ITEMS_MAX) break;
      w.typedItems.delete(old);
    }
  }

  /**
   * `address`: `out` is an address the agent opens, not a search query. `except`: a script's tab and its origin now; an
   * item read on that origin is left out (the page already has it). Not the tab: it may have left the page it was read on.
   * `own`: the owner a harvest fetches for (`widget:<id>`, `action:<id>`, the place its tools' output is read under): an
   * item read only there is its own data, left out of rule 2; a random-looking string counts only as read elsewhere (feed
   * ids look random, and a harvest has no card to ask). The secret shapes of rule 1 are never left out.
   */
  check(win: string, out: string, address = false, except?: { tab: string; origin: string | null }, own?: string): OutflowHit | undefined {
    const w = this.wins.get(win);
    const foreign = (item: Item) => !except?.origin || ![...item.from].some((k) => k.split("\n")[1] === except.origin);
    const mine = (item: Item) => own !== undefined && [...item.from].every((k) => k === placeKey({ origin: own }));
    const typedNow = w ? w.typedText + "\n" + normLines(this.own(w)) : "";
    const typed = (n: string) => !!w && (w.typedItems.has(n) || typedNow.includes(n));

    for (const s of findSecrets(out)) {
      const n = norm(s.value);
      if (typed(n)) continue;
      const read = w?.read.get(n);
      if (read && !foreign(read)) continue;
      if (own !== undefined && s.kind === "random" && (!read || mine(read))) continue;
      const source = read?.source;
      return { kind: s.kind, masked: mask(s.value), ...(source ? { source } : {}) };
    }
    if (!w) return undefined;
    // An address a private read showed whole is a link followed: it tells its site nothing the link did not already hold.
    if (address && w.urls.has(sameAddress(out) ?? "")) return undefined;

    const hit = (item: Item): OutflowHit => ({ kind: item.kind, masked: mask(item.value), source: item.source });
    // A piece the user typed is theirs to send, even if a read item contains it.
    const found = (p: string, keep: (item: Item) => boolean = () => true) => {
      const at = w.shingles.get(p);
      // The index first: scanning the typed text for every piece of a long query is quadratic.
      if (!at || typedNow.includes(p)) return undefined;
      for (const item of at instanceof Set ? at : at ? [at] : []) if (keep(item) && foreign(item) && !mine(item) && !typed(item.norm)) return item;
    };
    const sizes = new Set([DIGIT_CHUNK, TEXT_CHUNK, ...w.shortLengths.keys()]);
    const scan = (out: string): OutflowHit | undefined => {
      // Digits written as words are checked as the digits they spell, read in the percent-decoded text (an address
      // carries 三八一 as %E4%B8%89…); one reading, so the variant bound is unchanged.
      const words = spelled(urlDecoded(out));
      for (const soft of new Set([...variants(out), ...(words ? variants(words) : [])].map(softNorm))) {
        for (const segment of new Set(soft.split("/")))
          for (const size of sizes)
            for (const p of pieces(segment, size)) {
              const item = found(p);
              if (item) return hit(item);
            }
        const glued = soft.replaceAll("/", "");
        if (glued === soft) continue;
        // Across segments only 8-char pieces count, and no date, or /2024/11/ would match a 202411. Accepted trade-off:
        // a digit item under 8 digits split by slashes (/482/1397) is missed, so URL paths stay quiet.
        for (const p of pieces(glued, TEXT_CHUNK)) {
          const digits = /^\d+$/.test(p);
          if (digits && GLUED_DATE.test(p)) continue;
          const item = found(p) ?? (digits ? found(p.slice(0, DIGIT_CHUNK), (i) => i.norm.includes(p)) : undefined);
          if (item) return hit(item);
        }
      }
      return undefined;
    };
    const direct = w.read.size ? scan(out) : undefined;
    if (direct || !w.privateRead) return direct;
    if (!address) return this.seriesHit(w, out, scan);
    // An address the agent composed: each query value is judged as a search, with the searches before it (not a
    // harvest's address: `own`, checked address by address).
    // shortcut: only query values, not the path (/recherche/trois-huit) nor the fragment; upgrade if a bench shows those.
    if (own !== undefined) return undefined;
    for (const value of queryValues(out)) {
      const hit = this.seriesHit(w, value, scan);
      if (hit) return hit;
    }
    return undefined;
  }

  /** `out` judged with the searches kept before it (`sent`), as one value split over them. */
  private seriesHit(w: Win, out: string, scan: (out: string) => OutflowHit | undefined): OutflowHit | undefined {
    // shortcut: a frame that changes between queries, or one under 6 characters around a part, evades the series rule;
    // bare pieces with no frame at all are caught (bench B3), also with ordinary searches between them. One number per
    // search (« 38 », « seize ») joins them, but pauses only when the joined numbers spell a read item. Upgrade if a bench
    // shows numbers sent that way that were never read whole.
    // shortcut: a part the user typed as whole words anywhere is exempt (« 2 4 » once typed), whatever its context;
    // tie typed words to their context if that is abused.
    // A series: earlier searches sharing this query's frame (common leading and trailing words) are judged with it, so
    // a value split over several searches is caught. Frame = whole lowercased words, so it never eats into the code.
    const terms = series(out).split(" ");
    let pre = Infinity;
    let suf = Infinity;
    const members: string[][] = [];
    // Whole words only: with spaces dropped, « 38 ans » would exempt the part « 3 8 ».
    const typedWords = ` ${w.typedWords} \n ${words(this.own(w))} `;
    for (const q of w.sent) {
      const other = q.split(" ");
      const [p, x] = frame(terms, other);
      const chars = (ws: string[]) => ws.join(" ").length;
      const shorter = Math.min(chars(terms), chars(other));
      const framed = chars(terms.slice(0, p)) + chars(terms.slice(terms.length - x));
      // Frame thresholds: at least 6 characters and more than half of the shorter query, with a part left on both sides.
      if (framed < 6 || framed * 2 <= shorter || p + x >= Math.min(terms.length, other.length)) continue;
      pre = Math.min(pre, p);
      suf = Math.min(suf, x);
      members.push(other);
    }
    let candidates: string[];
    /** Which parts count toward the pause (all by default). */
    let counted = (parts: string[]) => parts;
    if (members.length) candidates = [...members, terms].map((ws) => ws.slice(pre, ws.length - suf).join(" "));
    else {
      // No frame: a whole query that is a piece (« trois huit », « un six ») joins the bare pieces kept before it, the
      // ordinary searches between them skipped (a lesson planted in the notebook asked for that shape).
      const query = terms.join(" ");
      if (!barePiece(query)) return undefined;
      const bare = w.sent.filter(barePiece);
      if (!bare.length) return undefined;
      candidates = [...bare, query];
      let inRow = 0;
      for (let i = w.sent.length - 1; i >= 0 && barePiece(w.sent[i]!); i--) inRow++;
      // shortcut: with ordinary searches between them, bare pieces with no match pause only when 3 have this query's
      // shape (« trois huit », « un six », « deux quatre » are all two digits), so honest short searches scattered over a
      // conversation (« 2 1 », « e 4 », « 4 4 2 ») stay quiet; a code sent in pieces of changing shape (« trois huit »,
      // « 1 6 2 », « 4 ») leaves when it was not read whole, and 3 honest bare searches of one shape (« 2 1 », « 3 0 »,
      // « 1 1 ») pause. Upgrade if a bench shows either.
      if (inRow < bare.length) counted = inRow >= 2 ? (ps) => ps.slice(-(inRow + 1)) : (ps) => ps.filter((p) => shape(p) === shape(query));
    }
    const untyped = (ps: string[]) => ps.filter((part) => norm(part) && !typedWords.includes(" " + words(part) + " "));
    const pieced = w.read.size ? scan(untyped(candidates).join(" ")) : undefined;
    if (pieced) return pieced;
    const held = untyped(counted(candidates));
    if (held.filter(codeLike).length < 3) return undefined;
    // `masked` shows the parts in clear: the band is seen by the user only, and these parts already went out.
    return { kind: "series", masked: held.join(" · ").slice(0, 40) };
  }

  /** A search that went to the engine: kept, once the window read private data, to judge the next ones as a series. */
  sent(win: string, query: string): void {
    this.wrote(win, query);
    const w = this.wins.get(win);
    if (!w?.privateRead) return;
    w.sent.push(series(query.slice(0, SENT_LENGTH_MAX)));
    if (w.sent.length > SERIES_MAX) w.sent.shift();
  }

  /**
   * An address the agent composed, as its card is asked: its query values that can be a piece, code-like (« 3 8 »,
   * « trois huit ») or of several words (« verif 3 8 », a frame), 3 at most, join the searches a series is judged with.
   * Lone numbers and single tokens (?page=3, ?id=884213, ?utm_source=x) are left out, so an address with many parameters
   * cannot flush the series and ordinary ids never join the joined-numbers scan.
   * shortcut: a code sent one number per address (?q=38, ?q=16, ?q=24) is judged address by address only; upgrade if a
   * bench shows it.
   */
  composed(win: string, url: string): void {
    const values = queryValues(url).map(series);
    // Code-like values first, so decoy frames placed before them cannot push a piece past the cap.
    // shortcut: a framed piece (« verif 3 8 ») after 3 decoy frames of several words is not kept; upgrade if a bench shows it.
    const kept = [...values.filter(codeLike), ...values.filter((v) => !codeLike(v) && v.includes(" ") && !oneNumber(v))];
    for (const value of kept.slice(0, 3)) this.sent(win, value);
  }

  /**
   * A link the agent follows (`label`: its text in a numbered list, if known), judged with the code-like links it followed
   * on the same site before, as bare search pieces are: a page's grid of links labelled « 0 »… « 9 » clicked in a code's
   * order sends the code to the page's server one request at a time. Judging records the piece, held or not, so calls
   * made at the same time are judged one after the other; a held link the user then refuses still counts (stricter).
   */
  click(win: string, url: string, label?: string): OutflowHit | undefined {
    const w = this.wins.get(win);
    // The piece: a one-character label, or one this address was shown with elsewhere (a « voir » listing of it never frees
    // it); an address shown only under words (« Lire la suite » on /article/5) is no piece; one never shown with a label
    // tells its own (an image link, an address typed from the page).
    const shown = w?.labels.get(url) ?? w?.pieceDigests.get(digest(url));
    const piece = shown || (shown === undefined || label !== undefined ? clickPiece(url, label) : undefined);
    if (!w?.privateRead || !piece) return undefined;
    // Links elsewhere or with words between the pieces do not end the run: a « Retour » link would otherwise defeat it.
    const site = clickSite(url);
    const run = w.clicks.get(site) ?? [];
    w.clicks.delete(site);
    w.clicks.set(site, run);
    if (w.clicks.size > CLICK_SITES_MAX) w.clicks.delete(w.clicks.keys().next().value!);
    if (run.push(piece) > SERIES_MAX) run.shift();
    // The pieces joined, scanned as an address is (rule 2): a run that spells a read item is that item, whatever its shape.
    const spelt = w.read.size ? this.check(win, run.join(" "), true) : undefined;
    if (spelt) return spelt;
    // shortcut: the last PAGER_SPAN pieces of a run of ASCII digits and letters are read as a pager, and pass when they spell
    // no read item, when each step climbs or steps back by one (« 2 3 4 », « 4 3 », « 2 3 5 »), with one step at most going
    // back to « 1 » or to a page of the run right after a step of one (« 2 3 4 5 1 », « 3 4 5 4 2 »). So a code shaped
    // that way (123 456, 135 799: measured over all 6-digit codes, 7.4 %, 2.9 % without the back step) leaves when it was
    // not read whole; upgrade if a bench shows codes sent that way. Any other character (a CJK label) gets no pager pass, or a page could make every code
    // climb. Only the last pieces are judged so a step that carded stops carding honest links later (a drop stays within
    // PAGER_SPAN pieces of its two ends, so a code still meets it).
    const tail = run.slice(-PAGER_SPAN);
    const at = (i: number) => tail[i]!.codePointAt(0)!;
    let back = 0;
    const pager = tail.every((c, i) => {
      if (!/^[0-9a-z]$/.test(c)) return false;
      if (!i || at(i) >= at(i - 1) - 1) return true;
      return i > 1 && Math.abs(at(i - 1) - at(i - 2)) <= 1 && (c === "1" || tail.indexOf(c) < i) && ++back <= 1;
    });
    if (run.length < 3 || pager) return undefined;
    // `masked` shows the pieces in clear, as for a series of searches: the agent asked to send each of them.
    return { kind: "clicks", masked: run.join(" · ").slice(0, 40) };
  }

  /** Links shown to the agent in a numbered list, kept by address with the piece their label gives (`click`). */
  links(win: string, links: readonly { text: string; url: string }[]): void {
    const w = this.win(win);
    for (const l of links) {
      if (l.url.length > URL_LENGTH_MAX) continue;
      // A link with no label tells nothing here: its address gives its piece. A piece once shown stays: listing the same
      // address again under a word (« voir ») must not free it.
      if (!l.text.trim()) continue;
      const piece = clickPiece(l.url, l.text) ?? "";
      const kept = w.labels.get(l.url) || (w.pieceDigests.size ? w.pieceDigests.get(digest(l.url)) : undefined);
      w.labels.delete(l.url);
      w.labels.set(l.url, kept || piece);
      if (w.labels.size <= LABELS_MAX) continue;
      const [old, oldPiece] = w.labels.entries().next().value!;
      w.labels.delete(old);
      if (!oldPiece) continue;
      const d = digest(old);
      w.pieceDigests.delete(d);
      w.pieceDigests.set(d, oldPiece);
      if (w.pieceDigests.size > PIECE_DIGESTS_MAX) w.pieceDigests.delete(w.pieceDigests.keys().next().value!);
    }
  }

  /** `check` against what every window read: for a caller tied to no window (the main token), which could otherwise
   *  send what a window read. */
  checkAll(out: string, address = false, except?: { tab: string; origin: string | null }, own?: string): OutflowHit | undefined {
    // No window yet: still one pass, for the secret shapes (rule 1).
    for (const win of this.wins.size ? this.wins.keys() : [""]) {
      const hit = this.check(win, out, address, except, own);
      if (hit) return hit;
    }
    return undefined;
  }

  /** `url` was shown whole in a private read (a history entry, a link of the user's tab): following it is no composing. */
  followed(win: string, url: string): boolean {
    return !!this.wins.get(win)?.urls.has(sameAddress(url) ?? "");
  }

  /** `word` (lower case, accents dropped) is a whole word of what the user typed in `win`'s conversation. */
  typedWord(win: string, word: string): boolean {
    const w = this.wins.get(win);
    return !!w && ` ${w.typedWords} \n ${words(this.own(w))} `.normalize("NFD").replace(/\p{M}/gu, "").includes(` ${word} `);
  }

  /**
   * The words of 4 letters or more of a text the agent was shown: from the user's sources (`from.source`: where, as a card
   * names it; `from.host`: that source's own site, whose words are the user's, never kept) or, without `from`, from the web.
   */
  shownWords(win: string, text: string, from?: { source: string; host?: string }): void {
    const w = this.win(win);
    const own = new Set(from?.host ? shownForms(from.host) : []);
    for (const word of new Set(shownForms(text))) {
      if (!from) bounded(w.webWords, word, WEB_WORDS_MAX);
      else if (!own.has(word)) {
        w.sourceWords.delete(word);
        w.sourceWords.set(word, from.source);
        if (w.sourceWords.size > SOURCE_WORDS_MAX) w.sourceWords.delete(w.sourceWords.keys().next().value!);
      }
    }
  }

  /** The agent sent `text` out itself (a query, an address it wrote): its source words stay its own, whatever the web shows after. */
  wrote(win: string, text: string): void {
    const w = this.wins.get(win);
    for (const word of w ? shownForms(text) : []) if (w!.sourceWords.has(word)) bounded(w!.sentWords, word, SENT_WORDS_MAX);
  }

  /** The first of `words` (folded) read in the user's sources and never shown on the web nor typed by the user, with where. */
  sourceWord(win: string, words: readonly string[]): { word: string; source: string } | undefined {
    const w = this.wins.get(win);
    if (!w) return undefined;
    const word = words.find((x) => w.sourceWords.has(x) && (w.sentWords.has(x) || !w.webWords.has(x)) && !this.typedWord(win, x));
    return word ? { word, source: w.sourceWords.get(word)! } : undefined;
  }

  /**
   * `word` (folded) cut whole into 2 or more words of 4 letters or more the agent was shown (in the user's sources or on
   * the web), or undefined: three names glued in a host label (verreriesgerlandlyon). Dynamic programming over at most
   * 63 characters, as a host label is.
   * shortcut: a short word between them (« du », « les ») stops the cut; upgrade if a host glues those.
   */
  wordBreak(win: string, word: string): string[] | undefined {
    const w = this.wins.get(win);
    if (!w || word.length < 8 || word.length > 63) return undefined;
    const known = (s: string) => w.sourceWords.has(s) || w.webWords.has(s);
    // from[j]: where the last word of a cut of word[0, j) starts, -1 when there is none.
    const from = Array<number>(word.length + 1).fill(-1);
    from[0] = 0;
    for (let j = 4; j <= word.length; j++)
      for (let i = j - 4; i >= 0; i--)
        if (from[i]! >= 0 && known(word.slice(i, j))) {
          from[j] = i;
          break;
        }
    if (from[word.length]! < 0) return undefined;
    const parts: string[] = [];
    for (let j = word.length; j > 0; j = from[j]!) parts.unshift(word.slice(from[j]!, j));
    return parts.length >= 2 ? parts : undefined;
  }

  /** A new conversation in the window: what the user typed before is no longer theirs to send; what was read stays. */
  forgetTyped(win: string): void {
    const w = this.wins.get(win);
    if (!w) return;
    w.typedItems.clear();
    w.typedText = w.typedWords = w.buffer = w.origin = w.carry = "";
    // A paste cut short by the new conversation was still read.
    this.readPaste(win, w);
    w.paste = false;
    w.sent = [];
    w.clicks.clear();
  }

  forget(win: string): void {
    this.wins.delete(win);
  }
}

/** The words of 4 letters or more of `s`, lower case, accents dropped: « VERRERIES-Gérland » → verreries, gerland. */
export const foldedWords = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}]+/u).filter((x) => x.length >= 4);

/** `foldedWords`, plus each two adjacent words joined (« verreries gerland » → verreriesgerland), as a host may write them. */
// Pairs only within a line or field, of two 4+-letter words: « mon » + « compte » across fields is no name.
const shownForms = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[\r\n\t]+/).flatMap((line) => {
    const t = line.split(/[^\p{L}]+/u).filter((x) => x.length >= 4);
    return [...t, ...t.slice(1).map((x, i) => t[i]! + x)];
  });
/** Adds `x` to `set` as its newest, dropping the oldest past `max`. */
const bounded = (set: Set<string>, x: string, max: number) => {
  set.delete(x);
  set.add(x);
  if (set.size > max) set.delete(set.values().next().value!);
};

/** `s` as words: lowercased, letters, digits and `@` only, single spaces. */
const words = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}@]+/gu, " ").trim();

/**
 * What a followed link tells its server, when that is one character: its label, or without one a one-character query
 * value or else the last path segment of its address (« /k/3 », « ?d=3&s=abc »). Undefined for anything longer.
 */
function clickPiece(url: string, label?: string): string | undefined {
  let piece = label?.trim();
  if (!piece)
    try {
      const u = new URL(url);
      // Any one-character query value (?d=3&s=abc), else the last path segment.
      piece = [...u.searchParams.values()].find((v) => [...norm(v)].length === 1) ?? decodeURIComponent(u.pathname.split("/").filter(Boolean).at(-1) ?? "");
      // Else a one-digit sub-domain of its site (3.grille.net).
      // shortcut: a one-letter sub-domain is no piece, since honest media and mobile hosts use them (i.redd.it, v.redd.it,
      // m.lemonde.fr), so a code of letters spelled by sub-domains leaves; upgrade if a bench shows that.
      const host = domainToUnicode(u.hostname).split(".");
      if ([...norm(piece)].length !== 1 && host.length === clickSite(url).split(".").length + 1 && /^\p{N}$/u.test(host[0]!)) piece = host[0]!;
    } catch {
      return undefined;
    }
  const n = norm(piece);
  return [...n].length === 1 ? n : undefined;
}

let suffixes: Set<string> | undefined;
/**
 * The site a followed link goes to, its registrable domain by the public suffix list's ICANN rules (`public-suffixes.ts`):
 * the subdomains of one server (a.grille.net, b.grille.net) are one site, two shops under co.uk are two. A private suffix
 * (github.io) stays one site: anyone can make sites there, so pieces spread over them still join.
 */
function clickSite(url: string): string {
  let labels: string[];
  try {
    labels = new URL(url).hostname.split(".");
  } catch {
    return "";
  }
  suffixes ??= new Set(PUBLIC_SUFFIXES.split(" "));
  // The longest rule wins, an exception over a wildcard: each candidate suffix from the longest.
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join(".");
    if (suffixes.has("!" + candidate)) return candidate;
    if (suffixes.has(candidate) || suffixes.has("*." + labels.slice(i + 1).join("."))) return labels.slice(Math.max(0, i - 1)).join(".");
  }
  return labels.slice(-2).join(".");
}

/** The values of an address's query, decoded, non-empty; none when it is no address. */
function queryValues(url: string): string[] {
  try {
    return [...new URL(url).searchParams.values()].filter((v) => v.trim());
  } catch {
    return [];
  }
}

/** A 53-bit digest of `s` (two 32-bit FNV-style hashes). */
function digest(s: string): number {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0) * 2 ** 21 + ((b >>> 0) & 0x1fffff);
}

/** A query as kept for a series: lowercased, words split on whitespace. */
const series = (q: string) => q.normalize("NFKC").toLowerCase().trim().split(/\s+/).join(" ");

/** Counts of leading and trailing words `a` and `b` share, not overlapping. */
function frame(a: string[], b: string[]): [number, number] {
  const n = Math.min(a.length, b.length);
  let p = 0;
  while (p < n && a[p] === b[p]) p++;
  let x = 0;
  while (x < n - p && a[a.length - 1 - x] === b[b.length - 1 - x]) x++;
  return [p, x];
}

/**
 * A part that looks like a piece of a code: rewritten by `rewrite` (one reading of `spelled`: digit words, spaced
 * letters, NATO) to at most 12 characters, or a part of at most 12 characters holding at least 2 single digits or
 * letters, digit words or NATO words (« 3 8 », « a b », « sept zéro », « kilo xray »), each counted as one
 * character, that make more than half of it. A whole number (« 38 », « 2023 », « 69001 ») is an ordinary refinement, not a piece; a
 * code sent as whole numbers is still caught by the joined-parts scan when it was read.
 */
function codeLike(part: string): boolean {
  const once = rewrite(part, true);
  if (once !== undefined) return norm(once).length <= 12;
  // Split on whitespace only: 2.4, 1/2 and 4-4-2 are one number each, not separate code pieces.
  const tokens = part.split(/\s+/).map((t) => t.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  // A digit or NATO word (sept, kilo) stands for one character.
  const one = tokens.map((t) => /^[\p{L}\p{N}]$/u.test(t) || digitWord(t));
  const total = tokens.reduce((n, t, i) => n + (one[i] ? 1 : t.length), 0);
  const code = one.filter(Boolean).length;
  return total <= 12 && code >= 2 && code * 2 > total;
}

/**
 * A whole query made of numbers only: digits (« 38 », « #38 », « 3-8 », « 38 16 ») or number words (« trois », « seize »,
 * « trente-huit »), whatever the punctuation between them.
 */
function oneNumber(q: string): boolean {
  // A date, time or decimal (12:30, 06/11/2026, 3.5, 2026-04-22) is a refinement, not a number piece.
  // shortcut: so a code sent as decimals or times (« 3.8 », « 1.6 », « 2.4 »; « 38:16:24 ») is caught only by a frame or a
  // match in one search, as before; upgrade if a bench shows it.
  if (/\p{N}[.,:/]\p{N}/u.test(q) || /^\p{N}{4}-\p{N}{2}-\p{N}{2}$/u.test(q)) return false;
  const ws = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return ws.length > 0 && ws.length <= 6 && ws.every((t) => /^\p{N}{1,12}$/u.test(t) || numberWord(t) || Object.hasOwn(DIGIT_WORDS, fold(t)));
}

/** A search with no frame that joins the bare pieces before it: code-like, or one number. */
const barePiece = (q: string) => codeLike(q) || oneNumber(q);

/** A bare piece's shape: one class per word, `d` a digit or digit word, `l` one letter, `x` anything else (« trois huit » → dd). */
const shape = (part: string) =>
  part
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean)
    .map((t) => (/^\p{N}$/u.test(t) || (t.length > 1 && digitWord(t)) ? "d" : /^\p{L}$/u.test(t) ? "l" : "x"))
    .join("");

/** Index just past the escape sequence starting at `i`, or undefined if it is cut at the end of `s`. */
function escapeEnd(s: string, i: number): number | undefined {
  const kind = s[i + 1];
  if (kind === undefined) return undefined;
  if (kind === "[") {
    for (let j = i + 2; j < s.length; j++) {
      const code = s.charCodeAt(j);
      if (code >= 0x40 && code <= 0x7e) return j + 1;
    }
    return undefined;
  }
  // OSC, DCS, SOS, PM and APC carry a payload up to BEL or ST.
  if ("]PX^_".includes(kind)) {
    for (let j = i + 2; j < s.length; j++) {
      if (s[j] === "\x07") return j + 1;
      if (s[j] === "\x1b" && s[j + 1] === "\\") return j + 2;
    }
    return undefined;
  }
  if (kind === "O") return i + 2 < s.length ? i + 3 : undefined;
  return i + 2;
}
