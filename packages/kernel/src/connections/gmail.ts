export type GmailMail = { from: string; subject: string; excerpt: string; date: string; link: string };
export type GmailAccount = { index: number; address: string; unread: number; mails: GmailMail[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, dec, hex, name) =>
    name ? ENTITIES[name.toLowerCase()]! : String.fromCodePoint(Number.parseInt(dec ?? hex, dec ? 10 : 16)));
}

function tag(xml: string, name: string): string {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decode(m[1]!.trim()) : "";
}

// shortcut: regexes on the Atom shape Google fixes; a structural change gives null (reported by the host).
export function parseGmailAtom(xml: string, index: number): GmailAccount | null {
  const count = /<fullcount>\s*(\d+)\s*<\/fullcount>/.exec(xml);
  if (!count) return null;
  const inbox = `https://mail.google.com/mail/u/${index}/#inbox`;
  const mails = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((e) => {
    const body = e[1]!;
    const href = /<link\b[^>]*\bhref="([^"]*)"/.exec(body)?.[1] ?? "";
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
  return { index, address: /[^\s<>@]+@[^\s<>@]+/.exec(tag(xml.replace(/<entry>[\s\S]*/, ""), "title"))?.[0] ?? "", unread: Number(count[1]), mails };
}
