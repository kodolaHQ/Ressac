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
  parseOutlook,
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
  type OutlookAccount,
  type OutlookKind,
  type SpacePaths,
  type WidgetRead,
} from "../../../packages/kernel/src/index.ts";
import type { SourceId } from "./home-sources.ts";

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
/** One account's own states: a failed read keeps its last mails (`stale`); `changed`: Outlook's page no longer reads. */
export type MailsAccount = {
  provider: "gmail" | "outlook";
  /** Gmail's /u/N. */
  index?: number;
  kind?: OutlookKind;
  address: string;
  unread: number;
  /** Outlook's « Autres » banner figure (« 12 », « 99+ »). */
  others?: string | null;
  signedOut: boolean;
  stale: boolean;
  changed?: boolean;
};
/** `kind`: an Outlook account's mail (none: Gmail's). */
export type MailsItem = GmailMail & { account: string; kind?: OutlookKind };
export type MailsEntry = {
  accounts: MailsAccount[];
  /** Every account's unread count, summed (« N mails non lus »). */
  unread: number;
  /** Each account's last 20, newest first. */
  mails: MailsItem[];
  /** Some account is signed out. */
  signedOut: boolean;
  /** Some account's last read failed: its mails are the previous read's. */
  stale: boolean;
  /** Gmail's last read failed with no Gmail account known yet (no account to carry it). */
  gmailFailed?: { signedOut: boolean };
  at: string;
  /** Added for the home only (connectionsView): each provider's unread, null without such an account (the tile drops it). */
  unreadGmail?: number | null;
  unreadOutlook?: number | null;
};
const OUTLOOK_KINDS: readonly OutlookKind[] = ["perso", "pro"];
/** An account's or a mail's part of the entry: Gmail, or one Outlook kind. */
type Part = "gmail" | OutlookKind;
const partOf = (a: { provider?: string; kind?: OutlookKind }): Part => (a.provider === "outlook" && a.kind ? a.kind : "gmail");
const mailPart = (m: { kind?: OutlookKind }): Part => m.kind ?? "gmail";

/** An entry as written by any version: accounts without `provider` are Gmail's, with the entry's states. */
function normalized(e: MailsEntry | undefined): MailsEntry | undefined {
  if (!e) return undefined;
  const accounts = (Array.isArray(e.accounts) ? e.accounts : []).map((a) => (a.provider ? a : { ...a, provider: "gmail" as const, signedOut: !!e.signedOut, stale: !!e.stale }));
  // The Gmail-only version kept a signed-out Gmail with no account as `signedOut` alone.
  const gmailFailed = e.gmailFailed ?? (!accounts.length && e.signedOut ? { signedOut: true } : undefined);
  return { ...e, accounts, mails: Array.isArray(e.mails) ? e.mails : [], ...(gmailFailed ? { gmailFailed } : {}) };
}

/** The entry as the home reads it: any version's, with « Votre journée »'s « 16 Gmail · 13 502 Outlook » sums. */
function forHome(e: MailsEntry): MailsEntry {
  const n = normalized(e)!;
  const sum = (p: MailsAccount["provider"]) => {
    const a = n.accounts.filter((x) => x.provider === p);
    return a.length ? a.reduce((t, x) => t + x.unread, 0) : null;
  };
  return { ...n, unreadGmail: sum("gmail"), unreadOutlook: sum("outlook") };
}

/** `last` with `part`'s accounts and mails replaced; null when the profile has nothing left. */
function withPart(last: MailsEntry | undefined, part: Part, accounts: MailsAccount[], mails: MailsItem[], at: string, gmailFailed?: { signedOut: boolean }): MailsEntry | null {
  const others = last?.accounts.filter((a) => partOf(a) !== part) ?? [];
  const order = (a: MailsAccount) => ["gmail", ...OUTLOOK_KINDS].indexOf(partOf(a));
  const all = [...others, ...accounts].sort((a, b) => order(a) - order(b));
  const failed = part === "gmail" ? gmailFailed : last?.gmailFailed;
  if (!all.length && !failed) return null;
  const time = (m: { date: string }) => Date.parse(m.date) || 0;
  const list = [...(last?.mails.filter((m) => mailPart(m) !== part) ?? []), ...mails].sort((a, b) => time(b) - time(a));
  return {
    accounts: all,
    unread: all.reduce((n, a) => n + a.unread, 0),
    mails: list,
    signedOut: !!failed?.signedOut || all.some((a) => a.signedOut),
    stale: !!failed || all.some((a) => a.stale),
    ...(failed ? { gmailFailed: failed } : {}),
    at,
  };
}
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
 * The built-in kind of this widget (Agenda, Mails, Météo, Flux): only in the folder of its name, and only while every file in it is a shipped file
 * left as is. A copy under another id, or an edited file, gets no connection data.
 */
export async function builtinFor(w: WidgetRead, models = DEFAULT_TEMPLATES): Promise<ConnectionKind | SourceId | null> {
  if ("error" in w) return null;
  const kind = w.declaration.builtin;
  if ((kind !== "agenda" && kind !== "mails" && kind !== "meteo-ressac" && kind !== "flux") || w.id !== kind) return null;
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
export async function builtinShown(c: SpacePaths, widgetsFolder: string, kind: ConnectionKind | SourceId): Promise<boolean> {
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
  reading: (kind: ConnectionKind, profile: string) => boolean = () => false,
): Promise<{ state: HomeState; connections: Record<string, { profile: string | null; empty: boolean; reading?: boolean }> }> {
  const connections: Record<string, { profile: string | null; empty: boolean; reading?: boolean }> = {};
  const widgets = await Promise.all(
    state.widgets.map(async (w): Promise<WidgetRead> => {
      // Only a widget that says it is the built-in is taken over; any other is the agent's, left whole.
      if ("error" in w || !CONNECTION_KINDS.includes(w.id as ConnectionKind) || w.declaration.builtin !== w.id) return w;
      // Only the shipped widget shows the connections; a data.json in its folder is never anyone's to show.
      const kind = (await builtinFor(w, models)) as ConnectionKind | null;
      // Never its example as if it were real (a stray .DS_Store, an edit): the empty state, until the folder is shipped again.
      if (!kind) {
        connections[w.id] = { profile, empty: true };
        return { ...w, data: null, example: null };
      }
      const profiles = ((await readConnectionData(folder, kind)) as ConnectionsData<unknown> | null)?.profiles;
      const data = profile !== null && profiles && typeof profiles === "object" && Object.hasOwn(profiles, profile) ? profiles[profile] : null;
      connections[w.id] = { profile, empty: data === null, ...(data === null && profile !== null && reading(kind, profile) && { reading: true }) };
      return { ...w, data: kind === "mails" && data && typeof data === "object" ? forHome(data as MailsEntry) : data, example: null };
    }),
  );
  return { state: { widgets }, connections };
}

export type ConnectionsState = Array<{
  id: string;
  gmail: Array<{ address: string }> | null;
  /** Gmail's. */
  signedOut: boolean;
  /** The recorded Outlook kinds' accounts (null: none recorded). */
  outlook: Array<{ kind: OutlookKind; address: string; signedOut: boolean; changed: boolean }> | null;
}>;

export function startConnections(o: {
  bridge: Bridge;
  /** `<dataDir>/connections`: each kind's data and the connected Gmail and Outlook kinds per profile (`state.json`), outside /workspace. */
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
  /** `state.json`; a file from the Gmail-only version has no `outlook`: none connected. */
  const readState = async (): Promise<{ gmail: Set<string>; outlook: Record<string, OutlookKind[]> }> => {
    try {
      const j = JSON.parse(await readFile(stateFile, "utf8")) as { gmail?: unknown; outlook?: unknown };
      const outlook: Record<string, OutlookKind[]> = {};
      if (j.outlook && typeof j.outlook === "object")
        for (const [id, kinds] of Object.entries(j.outlook)) {
          const k = Array.isArray(kinds) ? OUTLOOK_KINDS.filter((x) => kinds.includes(x)) : [];
          if (k.length) outlook[id] = k;
        }
      return { gmail: new Set(Array.isArray(j.gmail) ? j.gmail.filter((x): x is string => typeof x === "string") : []), outlook };
    } catch {
      return { gmail: new Set(), outlook: {} };
    }
  };
  const gmailProfiles = async () => (await readState()).gmail;
  const outlookKinds = async (profile: string) => {
    const r = (await readState()).outlook;
    return Object.hasOwn(r, profile) ? r[profile]! : [];
  };
  const setState = (f: (s: { gmail: Set<string>; outlook: Record<string, OutlookKind[]> }) => void) =>
    queued(stateFile, async () => {
      const s = await readState();
      f(s);
      await writeAtomic(stateFile, JSON.stringify({ gmail: [...s.gmail], outlook: s.outlook }));
    });
  const setGmail = (profile: string, on: boolean) => setState((s) => void (on ? s.gmail.add(profile) : s.gmail.delete(profile)));
  const setOutlook = (profile: string, kinds: OutlookKind[]) =>
    setState((s) => {
      const k = OUTLOOK_KINDS.filter((x) => kinds.includes(x));
      if (k.length) s.outlook[profile] = k;
      else delete s.outlook[profile];
    });
  /** Writes `profile`'s entry from its last one (null: nothing written); no entry left: it goes. */
  const changeEntry = (profile: string, f: (last: MailsEntry | undefined) => Promise<MailsEntry | null | undefined> | MailsEntry | null | undefined) =>
    change<MailsEntry>("mails", async (p) => {
      const last = normalized(Object.hasOwn(p, profile) ? p[profile] : undefined);
      const next = await f(last);
      if (next === undefined) return null;
      if (next) return { ...p, [profile]: next };
      if (!last) return null;
      delete p[profile];
      return p;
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
  async function gmail(profile: string, detect = false): Promise<{ fresh: GmailAccount[]; signedOut: boolean } | null> {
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
    const stale = signedOut || failed;
    await changeEntry(profile, async (last) => {
      // Forgotten meanwhile: nothing comes back.
      if (!detect && !(await gmailProfiles()).has(profile)) return undefined;
      const kept = last?.accounts.filter((a) => partOf(a) === "gmail") ?? [];
      if (stale) {
        // Never an empty « 0 non lus » after a failure: the last mails stay, marked stale.
        if (kept.length) return withPart(last, "gmail", kept.map((a) => ({ ...a, signedOut, stale: true })), last!.mails.filter((m) => mailPart(m) === "gmail"), now);
        if (detect && !fresh.length) return undefined;
        if (!fresh.length) return withPart(last, "gmail", [], [], now, { signedOut });
      } else if (detect && !fresh.length) return undefined;
      const list = fresh.flatMap((a) =>
        a.mails.slice(0, MAILS_PER_ACCOUNT).map((m) => ({ account: a.address, from: cap(m.from, 100), subject: cap(m.subject, 200), excerpt: cap(m.excerpt, 300), date: m.date, link: m.link })),
      );
      return withPart(last, "gmail", fresh.map(({ mails: _, ...a }) => ({ provider: "gmail" as const, ...a, signedOut, stale })), list, now);
    });
    return { fresh, signedOut };
  }

  /**
   * Reads `profile`'s recorded Outlook kinds only; `detect`: both, and records those with data. Each account keeps its own
   * states: a failure keeps its last mails (`stale`), an unreadable page marks it `changed`. Returns the accounts read.
   */
  async function outlook(profile: string, detect = false): Promise<OutlookAccount[] | null> {
    const kinds = detect ? [...OUTLOOK_KINDS] : await outlookKinds(profile);
    if (!kinds.length) return null;
    let r;
    try {
      r = await o.bridge.readConnections(profile, "outlook", undefined, kinds);
    } catch (e) {
      if (e instanceof ProfileDenied) {
        await change("mails", drop(profile));
        return null;
      }
      throw e;
    }
    type Read = OutlookAccount | "signed-out" | "unreachable" | "changed";
    const reads = new Map<OutlookKind, Read>(kinds.map((k) => [k, "unreachable"]));
    for (const x of r.outlook) {
      // Only the kinds asked for: never an account the user did not connect.
      if (!reads.has(x.kind)) continue;
      if (x.error) reads.set(x.kind, x.error === "signed-out" ? "signed-out" : "unreachable");
      else if (x.snapshot !== undefined) reads.set(x.kind, parseOutlook(x.snapshot, x.kind) ?? "changed");
    }
    const fresh = [...reads.values()].filter((v): v is OutlookAccount => typeof v === "object");
    // Recorded before its account is written: a crash between never leaves an account that forgetOutlook cannot reach.
    if (detect && fresh.length) await setOutlook(profile, [...(await outlookKinds(profile)), ...fresh.map((a) => a.kind)]);
    const now = clock().toISOString();
    await changeEntry(profile, async (last) => {
      const recorded = await outlookKinds(profile);
      let entry = last;
      let wrote = false;
      for (const [kind, v] of reads) {
        // Forgotten meanwhile, or found nothing at detection (a personal-only user is never signed out at work).
        if (!recorded.includes(kind) && !(detect && typeof v === "object")) continue;
        const keptMails = entry?.mails.filter((m) => mailPart(m) === kind) ?? [];
        const kept = entry?.accounts.find((a) => partOf(a) === kind);
        const account: MailsAccount =
          typeof v === "object"
            ? { provider: "outlook", kind, address: v.address, unread: v.unread, others: v.others, signedOut: false, stale: false, changed: false }
            : { ...(kept ?? { provider: "outlook", kind, address: "", unread: 0, others: null }), signedOut: v === "signed-out", stale: true, changed: v === "changed" };
        const mails = typeof v === "object" ? v.mails.map((m) => ({ ...m, account: v.address, kind })) : keptMails;
        entry = withPart(entry, kind, [account], mails, now) ?? undefined;
        wrote = true;
      }
      return wrote ? entry : undefined;
    });
    return fresh;
  }

  /** Every connected provider of `profile`, each written on its own. */
  const mails = (profile: string) => Promise.all([gmail(profile), outlook(profile)]).then(() => {});

  const logged = (what: string) => (e: unknown) => console.error(`[ressac] ${what} not harvested:`, (e as Error).name);
  /** The kind and profile reads in flight: the home shows no « Brancher » invitation while a first one runs. */
  const reading = new Set<string>();
  /** One profile's read of `kind`; without an entry yet the home hears its start and its end (the invitation goes, then comes back if nothing was found). */
  const read = async (kind: ConnectionKind, profile: string) => {
    const key = `${kind}\0${profile}`;
    const had = Object.hasOwn(((await readConnectionData(o.folder, kind)) as ConnectionsData<unknown> | null)?.profiles ?? {}, profile);
    reading.add(key);
    if (!had) o.onChange();
    try {
      await (kind === "agenda" ? agenda(profile) : mails(profile));
    } finally {
      reading.delete(key);
      if (!had) o.onChange();
    }
  };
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
        await Promise.all(profiles.map((id) => read(kind, id).catch(logged(kind))));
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
    /** A read of `profile`'s `kind` is in flight (connected, not read yet: no invitation to connect). */
    reading: (kind: ConnectionKind, profile: string) => reading.has(`${kind}\0${profile}`),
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
        (withAgenda ? read("agenda", profile) : change("agenda", drop(profile))).catch(logged("agenda")),
        ...(withMails ? [read("mails", profile).catch(logged("mails"))] : []),
      ]);
    },
    /** Per readable profile, its Gmail accounts and recorded Outlook kinds (null: not connected) from the mails data: addresses only. */
    async state(): Promise<ConnectionsState> {
      const [profiles, connected, data] = await Promise.all([o.profiles(), readState(), readConnectionData(o.folder, "mails")]);
      const entries = (data as ConnectionsData<MailsEntry> | null)?.profiles ?? {};
      return profiles.map((id) => {
        const e = normalized(Object.hasOwn(entries, id) ? entries[id] : undefined);
        const gmails = e?.accounts.filter((a) => partOf(a) === "gmail") ?? [];
        const kinds = Object.hasOwn(connected.outlook, id) ? connected.outlook[id]! : [];
        return {
          id,
          gmail: connected.gmail.has(id) ? gmails.map((a) => ({ address: a.address })) : null,
          signedOut: !!e?.gmailFailed?.signedOut || gmails.some((a) => a.signedOut),
          outlook: kinds.length
            ? kinds.map((kind) => {
                const a = e?.accounts.find((x) => partOf(x) === kind);
                return { kind, address: a?.address ?? "", signedOut: a?.signedOut ?? false, changed: a?.changed ?? false };
              })
            : null,
        };
      });
    },
    /** « Ajouter mes comptes Gmail »: reads now; one account or more connects the profile's Gmail. */
    async detectGmail(profile: string): Promise<{ gmail: Array<{ address: string }> | null; signedOut: boolean }> {
      if (!(await o.profiles()).includes(profile)) return { gmail: null, signedOut: false };
      const r = await gmail(profile, true);
      if (!r?.fresh.length) return { gmail: null, signedOut: r?.signedOut ?? false };
      await setGmail(profile, true);
      return { gmail: r.fresh.map((a) => ({ address: a.address })), signedOut: r.signedOut };
    },
    /** « Retirer » Gmail: no more reads of its session, its mails erased (Outlook's stay). */
    async forgetGmail(profile: string): Promise<void> {
      await setGmail(profile, false);
      await changeEntry(profile, (last) => (last ? withPart(last, "gmail", [], [], clock().toISOString()) : undefined));
    },
    /** « Ajouter mes comptes Outlook »: reads both kinds now; each with data is recorded (null: none found). */
    async detectOutlook(profile: string): Promise<{ outlook: Array<{ kind: OutlookKind; address: string }> | null }> {
      if (!(await o.profiles()).includes(profile)) return { outlook: null };
      const found = await outlook(profile, true);
      if (!found?.length) return { outlook: null };
      return { outlook: found.map((a) => ({ kind: a.kind, address: a.address })) };
    },
    /** « Retirer » one Outlook account: that kind no longer read, its account and mails erased (the others stay). */
    async forgetOutlook(profile: string, kind: OutlookKind): Promise<void> {
      await setOutlook(profile, (await outlookKinds(profile)).filter((k) => k !== kind));
      await changeEntry(profile, (last) => (last ? withPart(last, kind, [], [], clock().toISOString()) : undefined));
    },
    /** The first harvest, done (tests). */
    started,
    stop(): void {
      for (const t of timers) clearInterval(t);
    },
  };
}
