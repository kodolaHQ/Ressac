/** Webmail hosts: their pages are mail, never kept as text (the visit is). */
const WEBMAIL_HOSTS = new Set([
  "mail.google.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com",
  "mail.proton.me", "mail.yahoo.com", "app.fastmail.com",
]);

/** A webmail page: its text (the user's mail) is never kept in the history. */
export function isWebmail(url: string): boolean {
  try {
    const u = new URL(url);
    return WEBMAIL_HOSTS.has(u.hostname) || (u.hostname === "www.icloud.com" && /^\/mail(\/|$)/.test(u.pathname));
  } catch {
    return false;
  }
}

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
