import { LABELS } from "../../../../../packages/kernel/src/mask/table";

/**
 * The agent's text as HTML, for `{@html}`: paragraphs, lists, `**bold**`, `*em*`, inline and fenced code, http(s)
 * links. Everything else is escaped: no HTML from the agent (or a page it read) ever reaches the panel as markup.
 */

/** A masked label's chip, built by the caller (its own markup, trusted): `type` is the label's kind (`nom`, `iban`…). */
export type Chip = (label: string, type: string) => string;

export const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** A mailto: link stays text: the chrome has no mail opener for the panel. */
const SAFE_URL = /^https?:\/\//i;

/** Escaped text with its labels as chips (a user's message, a link's text). */
export function renderPlain(text: string, chip?: Chip): string {
  const html = escape(text);
  return chip ? html.replace(LABELS, (label, type: string) => chip(label, type)) : html;
}

/**
 * A title as plain text: its labels as their kind's words (`name`), and a label the title's length cut at its end dropped,
 * so no token, whole or cut, ever shows.
 */
export const plainTitle = (title: string, name: (type: string) => string): string =>
  title.replace(LABELS, (_label, type: string) => name(type)).replace(/\s*⟨[a-z]*(?:-[a-z0-9]*)?$/, "");

function emphasis(text: string, chip?: Chip): string {
  const html = escape(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<em>$2</em>");
  return chip ? html.replace(LABELS, (label, type: string) => chip(label, type)) : html;
}

/** A link's text may name another address than its target (a page's prompt injection): the real host shows next to it. */
function link(label: string, url: string, chip?: Chip): string {
  let host = "";
  let login = false;
  try {
    const u = new URL(url);
    host = u.host;
    login = u.username !== "" || u.password !== "";
  } catch {
    // no host to show
  }
  // Hidden only when the text is the address itself, with no login in it and the host as the parser reads it (a
  // look-alike letter turns into punycode there).
  const plain = label.trim() === url && !login && url.includes(`//${host}`);
  const real = !plain && host ? ` <span class="link-host">(${escape(host)})</span>` : "";
  return `<a href="${escape(url)}" title="${escape(url)}" rel="noopener">${emphasis(label, chip)}</a>${real}`;
}

function links(text: string, chip?: Chip): string {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)) {
    out += emphasis(text.slice(at, m.index), chip);
    out += SAFE_URL.test(m[2]!) ? link(m[1]!, m[2]!, chip) : emphasis(m[0], chip);
    at = m.index + m[0].length;
  }
  return out + emphasis(text.slice(at), chip);
}

/** A piece of code or a link: neither is opened by a `**` inside it. */
const ATOM = /`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)/g;

function inline(text: string, chip?: Chip): string {
  // A bold run holding code or a link goes around both: cut at them first, its `**` would stay apart, and shown.
  // The runs are read on a copy where code and links are blanked, at the same length: one expression reading both
  // backtracked for a time doubling with each link of an unclosed bold.
  const blanked = text.replace(ATOM, (atom) => "\0".repeat(atom.length));
  let out = "";
  let at = 0;
  // The run holds no space just inside its `**`.
  for (const m of blanked.matchAll(/\*\*(?=\S)([^*`\n]+)(?<=\S)\*\*/g)) {
    if (!m[1]!.includes("\0")) continue;
    const end = m.index + m[0].length;
    out += `${unbold(text.slice(at, m.index), chip)}<strong>${unbold(text.slice(m.index + 2, end - 2), chip)}</strong>`;
    at = end;
  }
  return out + unbold(text.slice(at), chip);
}

function unbold(text: string, chip?: Chip): string {
  return text
    .split(/(`[^`\n]+`)/)
    .map((part, i) => (i % 2 ? `<code>${escape(part.slice(1, -1))}</code>` : links(part, chip)))
    .join("");
}

/** `copy`: markup put first in each code block (its copy button). */
export function renderMarkdown(src: string, chip?: Chip, copy = ""): string {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  let list = null as { tag: "ul" | "ol"; items: string[] } | null;
  const flush = () => {
    if (paragraph.length) out.push(`<p>${paragraph.map((l) => inline(l, chip)).join("<br>")}</p>`);
    paragraph = [];
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i, chip)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) code.push(lines[i]!);
      out.push(`<pre>${copy}<code>${escape(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const item = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      const tag = item[1] ? "ul" : "ol";
      if (paragraph.length || list?.tag !== tag) flush();
      (list ??= { tag, items: [] }).items.push(item[2]!);
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      out.push(`<p><strong>${inline(heading[1]!, chip)}</strong></p>`);
      continue;
    }
    if (list) flush();
    paragraph.push(line);
  }
  flush();
  return out.join("");
}
