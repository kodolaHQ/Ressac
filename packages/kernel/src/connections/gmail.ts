export type GmailMail = { from: string; subject: string; excerpt: string; date: string; link: string };
export type GmailAccount = { index: number; address: string; unread: number; mails: GmailMail[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, dec, hex, name) =>
    name ? ENTITIES[name.toLowerCase()]! : String.fromCodePoint(Number.parseInt(dec ?? hex, dec ? 10 : 16)));
}

// Linear on purpose: the open tag stops at the next "<", the body is an indexOf (a lazy [\s\S]*? rescans to the end from every unclosed start).
function tag(xml: string, name: string): string {
  const m = new RegExp(`<${name}(?:\\s[^<>]*)?>`).exec(xml);
  if (!m) return "";
  const end = xml.indexOf(`</${name}>`, m.index + m[0].length);
  return end < 0 ? "" : decode(xml.slice(m.index + m[0].length, end).trim());
}

/** Each <entry> body up to the first </entry> after it, in order; same matches as /<entry>([\s\S]*?)<\/entry>/g in linear time. */
function entries(xml: string): string[] {
  const out: string[] = [];
  for (let start = xml.indexOf("<entry>"); start >= 0; start = xml.indexOf("<entry>", start)) {
    const end = xml.indexOf("</entry>", start + 7);
    if (end < 0) break;
    out.push(xml.slice(start + 7, end));
    start = end + 8;
  }
  return out;
}

// shortcut: regexes on the Atom shape Google fixes; a structural change gives null (reported by the host).
export function parseGmailAtom(xml: string, index: number): GmailAccount | null {
  const count = /<fullcount>\s*(\d+)\s*<\/fullcount>/.exec(xml);
  if (!count) return null;
  const inbox = `https://mail.google.com/mail/u/${index}/#inbox`;
  const mails = entries(xml).map((body) => {
    const href = /<link\b[^<>]*\bhref="([^"]*)"/.exec(body)?.[1] ?? "";
    // The link is rebuilt by us: only a hex message id from the feed is kept.
    const id = /[?&]message_id=([^&]*)/.exec(decode(href))?.[1] ?? "";
    return {
      from: tag(body, "name"),
      subject: tag(body, "title"),
      excerpt: tag(body, "summary"),
      date: tag(body, "issued") || tag(body, "modified"),
      link: /^[0-9a-f]{8,32}$/.test(id) ? `${inbox}/${id}` : inbox,
    };
  });
  return { index, address: /[^\s<>@]+@[^\s<>@]+/.exec(tag(xml.replace(/<entry>[\s\S]*/, ""), "title").slice(0, 320))?.[0] ?? "", unread: Number(count[1]), mails };
}
