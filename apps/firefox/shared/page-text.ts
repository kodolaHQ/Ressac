/** Webmail hosts and the name a visit of theirs is titled with: their pages are mail, never kept as text. */
const WEBMAIL_HOSTS = new Map([
  ["mail.google.com", "Gmail"],
  ["outlook.live.com", "Outlook"], ["outlook.office.com", "Outlook"], ["outlook.office365.com", "Outlook"], ["outlook.cloud.microsoft", "Outlook"],
  ["mail.proton.me", "Proton Mail"], ["mail.protonmail.com", "Proton Mail"],
  ["mail.yahoo.com", "Yahoo Mail"], ["mail.yahoo.co.jp", "Yahoo Mail"],
  ["mail.aol.com", "AOL Mail"],
  ["app.fastmail.com", "Fastmail"],
  ["messagerie.orange.fr", "Mail Orange"], ["mail.orange.fr", "Mail Orange"],
  ["webmail.free.fr", "Free Webmail"], ["zimbra.free.fr", "Free Webmail"],
  ["webmail.sfr.fr", "SFR Mail"], ["messagerie.sfr.fr", "SFR Mail"],
  ["webmail.laposte.net", "La Poste Mail"],
]);

/**
 * A webmail page's service name (« Gmail »), null for any other page. Its text (the user's mail) is never kept, and its
 * visit is titled with that name: a mail's tab title holds its subject and the user's address.
 */
export function webmailName(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname.replace(/\.$/, "");
    if (WEBMAIL_HOSTS.has(host)) return WEBMAIL_HOSTS.get(host)!;
    if (host.endsWith(".mail.yahoo.com")) return "Yahoo Mail";
    if (/\.gmx\.(fr|com|net)$/.test(host)) return "GMX";
    if ((host === "icloud.com" || host === "www.icloud.com") && /^\/mail(\/|$)/.test(u.pathname)) return "iCloud Mail";
    return null;
  } catch {
    return null;
  }
}

export const isWebmail = (url: string): boolean => webmailName(url) !== null;

export function isYoutubeVideo(url: string): boolean {
  try {
    const u = new URL(url);
    return /^((www|m)\.)?youtube\.com$/.test(u.hostname) && u.pathname === "/watch";
  } catch {
    return false;
  }
}

/** What the page actor reads. */
export interface PageParts {
  description?: string;
  body: string;
  video?: { title?: string; channel?: string; description?: string };
}

/** The retained text of a page: its non-empty parts, separated by a blank line. */
export function composeText(p: PageParts): string {
  const parts = p.video ? [p.video.title, p.video.channel, p.video.description] : [p.description, p.body];
  return parts
    .map((s) => s?.trim() ?? "")
    .filter(Boolean)
    .join("\n\n");
}
