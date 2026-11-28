import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_TEMPLATES,
  IcalError,
  ProfileDenied,
  languagesOf,
  ordinaryFile,
  parseGmailAtom,
  parseIcal,
  queued,
  readOneWidget,
  shippedWidgetFile,
  writeAtomic,
  DATA_MAX_SIZE,
  type BrowserBridge,
  type CalendarError,
  type CalendarEvent,
  type GmailAccount,
  type GmailMail,
  type HomeState,
  type SpacePaths,
  type WidgetRead,
} from "../../../packages/kernel/src/index.ts";

// Agenda and Mails: harvested here, per login profile, from what the chrome reads (calendar texts, Gmail feeds). No VM,
// no workshop, no agent tool: only this harvester calls readConnections, and nothing it writes names a calendar address.
// Their data lives in `<dataDir>/connections/<kind>.json`, never in a widget's data.json: a harvest's `previous`, the
// agent's widget tools and an agent widget in those folders never read it.

/** A kind's data, or null if absent, damaged or too big. */
export async function readConnectionData(folder: string, kind: ConnectionKind): Promise<unknown | null> {
  try {
    const text = await readFile(join(folder, `${kind}.json`), "utf8");
    return Buffer.byteLength(text) > DATA_MAX_SIZE ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

export type ConnectionKind = "agenda" | "mails";
export const CONNECTION_KINDS: readonly ConnectionKind[] = ["agenda", "mails"];

export type AgendaEntry = { events: CalendarEvent[]; errors: Array<{ calendar: string; message: string }>; at: string };
export type MailsEntry = {
  accounts: Array<Omit<GmailAccount, "mails">>;
  /** Every account's unread count, summed (« N mails non lus »). */
  unread: number;
  /** Each account's last 20, newest first. */
  mails: Array<GmailMail & { account: string }>;
  signedOut: boolean;
  /** The last read failed: these are the previous read's. */
  stale: boolean;
  at: string;
};
type ConnectionsData<E> = { profiles: Record<string, E> };
type Bridge = Required<Pick<BrowserBridge, "readConnections" | "loginProfiles">>;

const AGENDA_MS = 10 * 60_000;
const MAILS_MS = 5 * 60_000;
const WINDOW_DAYS = 30;
const MAILS_PER_ACCOUNT = 20;
const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const CALENDAR_MESSAGES: Record<CalendarError, string> = {
  address: "host-connections-calendar-address",
  unreachable: "host-connections-calendar-unreachable",
  "not-calendar": "host-connections-calendar-not-calendar",
  primary: "host-connections-calendar-primary",
};

/** The agenda window: from the start of today (local) for 30 days. */
function agendaWindow(now: Date): { from: Date; to: Date } {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + WINDOW_DAYS) };
}

/** Events found in a calendar text over the agenda window, or null when unreadable (Réglages' « N événements trouvés »). */
export function countEvents(ics: unknown, now = new Date()): { events: number } | { error: "unreadable" } {
  if (typeof ics !== "string") return { error: "unreadable" };
  try {
    return { events: parseIcal(ics, { calendar: "", ...agendaWindow(now) }).length };
  } catch {
    return { error: "unreadable" };
  }
}

/**
 * The built-in kind of this widget: only in the folder of its name, and only while every file in it is a shipped file
 * left as is. A copy under another id, or an edited file, gets no connection data.
 */
export async function builtinFor(w: WidgetRead, models = DEFAULT_TEMPLATES): Promise<ConnectionKind | null> {
  if ("error" in w) return null;
  const kind = w.declaration.builtin;
  if ((kind !== "agenda" && kind !== "mails") || w.id !== kind) return null;
  const entries = await readdir(w.folder, { withFileTypes: true }).catch(() => null);
  if (!entries?.length) return null;
  const langs = await languagesOf(models);
  for (const e of entries) {
    const content = e.isFile() ? await ordinaryFile(join(w.folder, e.name)) : null;
    if (!content || !(await shippedWidgetFile(models, langs, kind, e.name, content))) return null;
  }
  return kind;
}

/** The kind's built-in widget is on this home (the harvester reads a kind only then). */
export async function builtinShown(c: SpacePaths, widgetsFolder: string, kind: ConnectionKind): Promise<boolean> {
  const w = await readOneWidget(c, widgetsFolder, kind);
  return !!w && (await builtinFor(w)) === kind;
}

/** The space's login profile when a read may use it; null for a private space, an unknown one, or no answer. */
export async function profileOf(bridge: Pick<Bridge, "loginProfiles">, space: unknown): Promise<string | null> {
  if (typeof space !== "string") return null;
  try {
    const { spaces } = await bridge.loginProfiles();
    return Object.hasOwn(spaces, space) ? (spaces[space] ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * The home as the space `profile` shows it: each built-in Agenda and Mails gets that profile's entry only (null: the
 * « Brancher » empty state), never its example. A widget in those folders that is not the shipped one gets no data at all.
 */
export async function connectionsView(
  state: HomeState,
  profile: string | null,
  folder: string,
  models = DEFAULT_TEMPLATES,
): Promise<{ state: HomeState; connections: Record<string, { profile: string | null; empty: boolean }> }> {
  const connections: Record<string, { profile: string | null; empty: boolean }> = {};
  const widgets = await Promise.all(
    state.widgets.map(async (w): Promise<WidgetRead> => {
      if ("error" in w || !CONNECTION_KINDS.includes(w.id as ConnectionKind)) return w;
      // Only the shipped widget shows the connections; a data.json in its folder is never anyone's to show.
      const kind = await builtinFor(w, models);
      // Never its example as if it were real (a stray .DS_Store, an edit): the empty state, until the folder is shipped again.
      if (!kind) {
        connections[w.id] = { profile, empty: true };
        return { ...w, data: null, example: null };
      }
      const profiles = ((await readConnectionData(folder, kind)) as ConnectionsData<unknown> | null)?.profiles;
      const data = profile !== null && profiles && typeof profiles === "object" && Object.hasOwn(profiles, profile) ? profiles[profile] : null;
      connections[w.id] = { profile, empty: data === null };
      return { ...w, data, example: null };
    }),
  );
  return { state: { widgets }, connections };
}

export type ConnectionsState = Array<{ id: string; gmail: Array<{ address: string }> | null; signedOut: boolean }>;

export function startConnections(o: {
  bridge: Bridge;
  /** `<dataDir>/connections`: each kind's data and the « Gmail connected » profiles (`state.json`), outside /workspace. */
  folder: string;
  /** The readable login profiles (none a private space uses). */
  profiles: () => Promise<string[]>;
  say: (id: string, args?: Record<string, string>) => string;
  clock?: () => Date;
  onChange: () => void;
  /** The kind's built-in widget is on the home: without its tile, nothing of that kind is read. */
  shown: (kind: ConnectionKind) => Promise<boolean>;
}) {
  const clock = o.clock ?? (() => new Date());

  /** Read, change and write one kind's data in series; `f` returns null: nothing written. */
  const change = <E>(kind: ConnectionKind, f: (profiles: Record<string, E>) => Promise<Record<string, E> | null> | Record<string, E> | null) =>
    queued(join(o.folder, `${kind}.json`), async () => {
      const d = (await readConnectionData(o.folder, kind)) as ConnectionsData<E> | null;
      const next = await f(d?.profiles && typeof d.profiles === "object" ? { ...d.profiles } : {});
      if (!next) return;
      const text = JSON.stringify({ profiles: next });
      if (Buffer.byteLength(text) > DATA_MAX_SIZE) throw new Error(`${kind}: data too big`);
      await writeAtomic(join(o.folder, `${kind}.json`), text);
      o.onChange();
    });
  const drop = (profile: string) => (p: Record<string, unknown>) => {
    if (!Object.hasOwn(p, profile)) return null;
    delete p[profile];
    return p;
  };

  const stateFile = join(o.folder, "state.json");
  const gmailProfiles = async (): Promise<Set<string>> => {
    try {
      const j = JSON.parse(await readFile(stateFile, "utf8")) as { gmail?: unknown };
      return new Set(Array.isArray(j.gmail) ? j.gmail.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  };
  const setGmail = (profile: string, on: boolean) =>
    queued(stateFile, async () => {
      const s = await gmailProfiles();
      if (on) s.add(profile);
      else s.delete(profile);
      await writeAtomic(stateFile, JSON.stringify({ gmail: [...s] }));
    });

  async function agenda(profile: string): Promise<void> {
    let r;
    try {
      r = await o.bridge.readConnections(profile, "calendars");
    } catch (e) {
      if (e instanceof ProfileDenied) return change("agenda", drop(profile));
      throw e;
    }
    if (!r.calendars.length) return change("agenda", drop(profile));
    const now = clock();
    const window = agendaWindow(now);
    const events: CalendarEvent[] = [];
    const errors: AgendaEntry["errors"] = [];
    for (const c of r.calendars) {
      if (c.ics === undefined) {
        errors.push({ calendar: c.name, message: o.say(CALENDAR_MESSAGES[c.error ?? "unreachable"], { host: c.host }) });
        continue;
      }
      try {
        events.push(...parseIcal(c.ics, { calendar: c.name, ...window }));
      } catch (e) {
        // One bad calendar never hides the others; logged by kind only, its text is the user's.
        if (!(e instanceof IcalError)) console.error("[ressac] calendar not parsed:", (e as Error).name);
        errors.push({ calendar: c.name, message: o.say("host-connections-calendar-unreadable", { host: c.host }) });
      }
    }
    const at = (e: CalendarEvent) => new Date(e.allDay ? `${e.start}T00:00:00` : e.start).getTime();
    events.sort((a, b) => at(a) - at(b));
    await change<AgendaEntry>("agenda", (p) => ({ ...p, [profile]: { events, errors, at: now.toISOString() } }));
  }

  /** Reads `profile`'s Gmail; `detect`: even when not connected yet (« Ajouter mes comptes Gmail »). */
  async function mails(profile: string, detect = false): Promise<{ fresh: GmailAccount[]; signedOut: boolean } | null> {
    if (!detect && !(await gmailProfiles()).has(profile)) return null;
    let r;
    try {
      r = await o.bridge.readConnections(profile, "gmail");
    } catch (e) {
      if (e instanceof ProfileDenied) {
        await change("mails", drop(profile));
        return null;
      }
      throw e;
    }
    const fresh: GmailAccount[] = [];
    let signedOut = false;
    let failed = false;
    for (const g of r.gmail) {
      if (g.error === "signed-out") signedOut = true;
      // The parser puts the index in links: only /u/0 to /u/5, as the chrome reads.
      else if (g.xml === undefined || !Number.isInteger(g.index) || g.index < 0 || g.index > 5) failed = true;
      else {
        const a = parseGmailAtom(g.xml, g.index);
        if (a) fresh.push(a);
        else failed = true;
      }
    }
    // Gmail answers /u/N with the /u/0 account when N does not exist: keep the lowest index per address.
    fresh.sort((a, b) => a.index - b.index);
    fresh.splice(0, fresh.length, ...fresh.filter((a, i) => fresh.findIndex((b) => b.address === a.address) === i));
    const now = clock().toISOString();
    await change<MailsEntry>("mails", async (p) => {
      // Forgotten meanwhile: nothing comes back.
      if (!detect && !(await gmailProfiles()).has(profile)) return null;
      const last = Object.hasOwn(p, profile) ? p[profile] : undefined;
      if (signedOut || failed) {
        // Never an empty « 0 non lus » after a failure: the last mails stay, marked stale.
        if (last) return { ...p, [profile]: { ...last, signedOut, stale: true } };
        if (detect && !fresh.length) return null;
      }
      const list = fresh.flatMap((a) =>
        a.mails.slice(0, MAILS_PER_ACCOUNT).map((m) => ({ account: a.address, from: cap(m.from, 100), subject: cap(m.subject, 200), excerpt: cap(m.excerpt, 300), date: m.date, link: m.link })),
      );
      const time = (m: { date: string }) => Date.parse(m.date) || 0;
      list.sort((a, b) => time(b) - time(a));
      const entry: MailsEntry = {
        accounts: fresh.map(({ mails: _, ...a }) => a),
        unread: fresh.reduce((n, a) => n + a.unread, 0),
        mails: list,
        signedOut,
        stale: signedOut || failed,
        at: now,
      };
      return { ...p, [profile]: entry };
    });
    return { fresh, signedOut };
  }

  const logged = (what: string) => (e: unknown) => console.error(`[ressac] ${what} not harvested:`, (e as Error).name);
  const running = new Map<ConnectionKind, Promise<void>>();
  /** Every readable profile of one kind; profiles gone (or now private) lose their entry. A run in flight is not doubled. */
  const all = (kind: ConnectionKind) => {
    const r =
      running.get(kind) ??
      (async () => {
        const profiles = await o.profiles();
        await change(kind, (p) => {
          const gone = Object.keys(p).filter((k) => !profiles.includes(k));
          for (const k of gone) delete p[k];
          return gone.length ? p : null;
        });
        if (!(await o.shown(kind))) return;
        await Promise.all(profiles.map((id) => (kind === "agenda" ? agenda(id) : mails(id).then(() => {})).catch(logged(kind))));
      })()
        .catch(logged(kind))
        .finally(() => running.delete(kind));
    running.set(kind, r);
    return r;
  };

  const timers = [setInterval(() => void all("agenda"), AGENDA_MS), setInterval(() => void all("mails"), MAILS_MS)];
  for (const t of timers) t.unref?.();
  const started = Promise.all([all("agenda"), all("mails")]);

  return {
    /** At launch, every 10 min (Agenda) and 5 min (Mails), and here on any change of a profile's connections. */
    async refresh(profile?: string): Promise<void> {
      if (profile === undefined) {
        await Promise.all([all("agenda"), all("mails")]);
        return;
      }
      const [withAgenda, withMails] = await Promise.all([o.shown("agenda"), o.shown("mails")]);
      // No Agenda tile: no read, but a changed calendar list makes the kept entry wrong, so it goes (showOnHome reads again).
      // The mails entry stays: Réglages lists the Gmail accounts from it.
      await Promise.all([
        (withAgenda ? agenda(profile) : change("agenda", drop(profile))).catch(logged("agenda")),
        ...(withMails ? [mails(profile).catch(logged("mails"))] : []),
      ]);
    },
    /** Per readable profile, its Gmail accounts (null: not connected) from the mails data: addresses only. */
    async state(): Promise<ConnectionsState> {
      const [profiles, connected, data] = await Promise.all([o.profiles(), gmailProfiles(), readConnectionData(o.folder, "mails")]);
      const entries = (data as ConnectionsData<MailsEntry> | null)?.profiles ?? {};
      return profiles.map((id) => {
        const e = Object.hasOwn(entries, id) ? entries[id] : undefined;
        return { id, gmail: connected.has(id) ? (e?.accounts ?? []).map((a) => ({ address: a.address })) : null, signedOut: e?.signedOut ?? false };
      });
    },
    /** « Ajouter mes comptes Gmail »: reads now; one account or more connects the profile's Gmail. */
    async detectGmail(profile: string): Promise<{ gmail: Array<{ address: string }> | null; signedOut: boolean }> {
      if (!(await o.profiles()).includes(profile)) return { gmail: null, signedOut: false };
      const r = await mails(profile, true);
      if (!r?.fresh.length) return { gmail: null, signedOut: r?.signedOut ?? false };
      await setGmail(profile, true);
      return { gmail: r.fresh.map((a) => ({ address: a.address })), signedOut: r.signedOut };
    },
    /** « Retirer » Gmail: no more reads of its session, its mails erased. */
    async forgetGmail(profile: string): Promise<void> {
      await setGmail(profile, false);
      await change("mails", drop(profile));
    },
    /** The first harvest, done (tests). */
    started,
    stop(): void {
      for (const t of timers) clearInterval(t);
    },
  };
}
