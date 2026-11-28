// What Agenda and Mails show for a login profile: the raw calendar texts and Gmail feeds, parsed by the kernel.
import { readableProfiles } from "../../core/agent/invisible-read";
import { ProfileDenied, type ConnectionsRead } from "../shims/kernel";
import type { BrowserState } from "../../shared/model";
import type { Calendars } from "./store";

const GMAIL = "mail.google.com";
const GMAIL_ACCOUNTS = 6;
/** Fixed here: no caller names another address read with the user's session. */
const feed = (i: number) => `https://${GMAIL}/mail/u/${i}/feed/atom`;

/** chrome/agent/invisible.ts's readRaw, on the store. */
export type ReadRaw = (url: string, o: { profile: string; domains: string[] }, signal?: AbortSignal) => Promise<{ url: string; text: string }>;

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
  only: "calendars" | "gmail",
  d: { readRaw: ReadRaw; calendars: Pick<Calendars, "readCalendars"> },
  signal?: AbortSignal,
): Promise<ConnectionsRead> {
  const check = () => {
    if (!readableProfiles(store.state).includes(profile)) throw new ProfileDenied(profile);
  };
  check();
  // One kind at a time: Gmail is read with the session only for a profile whose Gmail is connected.
  const calendars = only === "calendars" ? await d.calendars.readCalendars(profile) : [];
  const gmail = only === "gmail" ? await readGmail(profile, d.readRaw, signal) : [];
  // The profile went to a private space during the read: nothing leaves.
  check();
  return { calendars, gmail };
}
