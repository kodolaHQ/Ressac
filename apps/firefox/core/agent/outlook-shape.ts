// The page actor's Outlook snapshot as the parent keeps it: the web process is untrusted, so only the known fields,
// types and sizes pass (parseOutlook in the kernel then reads them).

const CONVERSATIONS_MAX = 40;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
const rec = (v: unknown) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

/** null for anything but an object (the actor's « loaded without Outlook's data »). */
export function shapeOutlook(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return null;
  const s = raw as Record<string, unknown>;
  const conversations = Array.isArray(s.conversations)
    ? s.conversations.slice(0, CONVERSATIONS_MAX).map((c) => {
        const r = rec(c);
        const from = rec(r.from);
        return { id: text(r.id, 500), subject: text(r.subject, 500), from: { name: text(from.name, 300), address: text(from.address, 300) }, date: text(r.date, 100), preview: text(r.preview, 300), unread: r.unread === true };
      })
    : undefined;
  return {
    account: text(s.account, 300),
    inboxUnread: Number.isInteger(s.inboxUnread) && (s.inboxUnread as number) >= 0 ? (s.inboxUnread as number) : undefined,
    rowCount: typeof s.rowCount === "number" ? s.rowCount : undefined,
    focused: s.focused === true,
    othersNew: text(s.othersNew, 20),
    conversations,
  };
}
