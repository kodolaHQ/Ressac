// What Agenda and Mails show for a login profile: the raw calendar texts, Gmail feeds and Outlook snapshots, parsed by the kernel.
import { readableProfiles } from "../../core/agent/invisible-read";
import { ProfileDenied, type ConnectionsRead, type OutlookKind } from "../shims/kernel";
import type { BrowserState } from "../../shared/model";
import type { Calendars } from "./store";

const GMAIL = "mail.google.com";
const GMAIL_ACCOUNTS = 6;
/** Fixed here: no caller names another address read with the user's session. */
const feed = (i: number) => `https://${GMAIL}/mail/u/${i}/feed/atom`;

/** chrome/agent/invisible.ts's readRaw, on the store. */
export type ReadRaw = (url: string, o: { profile: string; domains: string[] }, signal?: AbortSignal) => Promise<{ url: string; text: string }>;

/** chrome/agent/invisible.ts's readOutlook, on the store. */
export type ReadOutlook = (url: string, o: { profile: string; domains: string[] }, signal?: AbortSignal) => Promise<{ url: string; snapshot: unknown }>;

/** Fixed here too: the only Outlook addresses read with the user's session, and the one domain each may load. */
const OUTLOOK: Record<OutlookKind, { url: string; domain: string }> = {
  perso: { url: "https://outlook.live.com/mail/0/", domain: "outlook.live.com" },
  pro: { url: "https://outlook.office.com/mail/", domain: "outlook.office.com" },
};

/** Each asked kind at its fixed address: a page that left it (login.live.com, login.microsoftonline.com) is signed out. */
async function readOutlookKinds(profile: string, kinds: OutlookKind[], readOutlook: ReadOutlook, signal?: AbortSignal): Promise<ConnectionsRead["outlook"]> {
  const out: ConnectionsRead["outlook"] = [];
  for (const kind of kinds) {
    const { url, domain } = OUTLOOK[kind];
    let page: { url: string; snapshot: unknown };
    try {
      page = await readOutlook(url, { profile, domains: [domain] }, signal);
    } catch (e) {
      if (e instanceof ProfileDenied || signal?.aborted) throw e;
      out.push({ kind, error: "unreachable" });
      continue;
    }
    // null: loaded without Outlook's data (the host's « Outlook a changé »). undefined: readOutlook stopped a navigation
    // off the address: to another host (the sign-in page) it is signed out, on Outlook's own host the page changed.
    if (page.snapshot !== undefined) out.push({ kind, snapshot: page.snapshot });
    else out.push(hostOf(page.url) === domain ? { kind, snapshot: null } : { kind, error: "signed-out" });
  }
  return out;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

const landed = (url: string, i: number) => {
  try {
    const u = new URL(url);
    return u.origin + u.pathname === feed(i);
  } catch {
    return false;
  }
};

/**
 * The Gmail accounts of the profile's session, /u/0 to /u/5 in order: the first index that does not answer its own
 * feed ends them (Google sends a missing account elsewhere). No feed at /u/0: signed out.
 */
async function readGmail(profile: string, readRaw: ReadRaw, signal?: AbortSignal): Promise<ConnectionsRead["gmail"]> {
  const out: ConnectionsRead["gmail"] = [];
  for (let i = 0; i < GMAIL_ACCOUNTS; i++) {
    let page: { url: string; text: string };
    try {
      page = await readRaw(feed(i), { profile, domains: [GMAIL] }, signal);
    } catch (e) {
      if (e instanceof ProfileDenied || signal?.aborted) throw e;
      out.push({ index: i, error: "unreachable" });
      break;
    }
    if (landed(page.url, i) && page.text.includes("<feed")) {
      out.push({ index: i, xml: page.text });
      continue;
    }
    if (i === 0) out.push({ index: 0, error: "signed-out" });
    break;
  }
  return out;
}

/** Throws ProfileDenied for an unknown profile or one a private space uses, before anything is read and after. */
export async function readConnections(
  store: { state: Pick<BrowserState, "profiles" | "spaces"> },
  profile: string,
  only: "calendars" | "gmail" | "outlook",
  d: { readRaw: ReadRaw; readOutlook: ReadOutlook; calendars: Pick<Calendars, "readCalendars"> },
  signal?: AbortSignal,
  /** The Outlook addresses to read; both by default (detection). */
  kinds: OutlookKind[] = ["perso", "pro"],
): Promise<ConnectionsRead> {
  const check = () => {
    if (!readableProfiles(store.state).includes(profile)) throw new ProfileDenied(profile);
  };
  check();
  // One kind at a time: Gmail and Outlook are read with the session only for a profile whose mails are connected.
  const calendars = only === "calendars" ? await d.calendars.readCalendars(profile) : [];
  const gmail = only === "gmail" ? await readGmail(profile, d.readRaw, signal) : [];
  const outlook = only === "outlook" ? await readOutlookKinds(profile, kinds, d.readOutlook, signal) : [];
  // The profile went to a private space during the read: nothing leaves.
  check();
  return { calendars, gmail, outlook };
}
