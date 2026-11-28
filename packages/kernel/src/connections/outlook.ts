import type { GmailMail } from "./gmail.js";

export type OutlookKind = "perso" | "pro";
export type OutlookSnapshot = { account?: unknown; inboxUnread?: unknown; rowCount?: unknown; focused?: unknown; othersNew?: unknown; conversations?: unknown };
export type OutlookAccount = { kind: OutlookKind; address: string; unread: number; others: string | null; mails: GmailMail[] };

const LINK_BASE: Record<OutlookKind, string> = { perso: "https://outlook.live.com/mail/0/inbox/id/", pro: "https://outlook.office.com/mail/inbox/id/" };
export const OUTLOOK_SIGN_IN: Record<OutlookKind, string> = { perso: "https://outlook.live.com/mail/", pro: "https://outlook.office.com/mail/" };
export const outlookLink = (kind: OutlookKind, conversationId: string): string => LINK_BASE[kind] + encodeURIComponent(conversationId);

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

export function parseOutlook(s: unknown, kind: OutlookKind): OutlookAccount | null {
  const snap = rec(s);
  if (typeof snap.inboxUnread !== "number" || !Number.isInteger(snap.inboxUnread) || snap.inboxUnread < 0 || !Array.isArray(snap.conversations)) return null;
  // Unread mail and shown rows, yet no row read: Outlook's store changed, never « 0 non lus ».
  if (snap.inboxUnread > 0 && typeof snap.rowCount === "number" && snap.rowCount > 0 && snap.conversations.length === 0) return null;
  const mails: (GmailMail & { t: number })[] = [];
  for (const raw of snap.conversations) {
    const c = rec(raw);
    const id = str(c.id), subject = str(c.subject);
    if (c.unread !== true || !id || !subject) continue;
    const from = rec(c.from), date = str(c.date);
    mails.push({
      from: (str(from.name) || str(from.address)).slice(0, 100),
      subject: subject.slice(0, 200),
      excerpt: str(c.preview).slice(0, 300),
      date,
      link: outlookLink(kind, id),
      t: Date.parse(date) || 0,
    });
  }
  mails.sort((a, b) => b.t - a.t);
  const others = snap.focused === true && /^\d{1,3}\+?$/.test(str(snap.othersNew)) && !/^0+\+?$/.test(str(snap.othersNew)) ? str(snap.othersNew) : null;
  return { kind, address: str(snap.account), unread: snap.inboxUnread, others, mails: mails.slice(0, 20).map(({ t: _t, ...m }) => m) };
}
