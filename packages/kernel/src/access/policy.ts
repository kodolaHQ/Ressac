import type { TabInfo } from "../mcp/bridge.js";
import { containerPortRange } from "../container/workshop.js";

function origin(url: string): string | null {
  try {
    const o = new URL(url).origin;
    return o === "null" ? null : o;
  } catch {
    return null;
  }
}

/** The agent's demos run in the container and open locally. */
export function isLocal(url: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

export type DevRight = "console" | "network" | "performance" | "act";
export const DEV_RIGHTS: readonly DevRight[] = ["console", "network", "performance", "act"];

export interface TabAccessState {
  read: boolean;
  rights: DevRight[];
  built: boolean;
  running: boolean;
}

/** Origins `readOn` keeps at most (oldest out). */
export const READ_ORIGINS_MAX = 1000;

/** Default ports of the agent's demos: those of the container. */
const portDemo = (port: number): boolean => {
  const [min, max] = containerPortRange();
  return port >= min && port <= max;
};

/**
 * What the agent may read (spec §8.2): a tab the user gave it with @ or on a card, or a local demo the agent
 * opened itself. Opening the panel or speaking from a tab gives nothing. An outside site opened by
 * the agent (Gmail, its bank…) still needs a request. A permission holds for one site (origin):
 * if the user changes site, it lapses.
 */
export class AccessPolicy {
  /** tab id → authorized origin */
  private readonly permissions = new Map<string, string>();
  /** tab id → origin where the agent built what it shows */
  private readonly builtTabs = new Map<string, string>();
  /** tab id → rights granted by the user, valid for one origin */
  private readonly rights = new Map<string, { origin: string; list: Set<DevRight> }>();
  /** tab id → rights denied, not askable again before the user's next message */
  private readonly denial = new Map<string, Set<DevRight>>();
  /** tab id → rights cut, until the tab closes or the user grants them again (a new discussion elsewhere never lifts them) */
  private readonly cuts = new Map<string, Set<DevRight>>();
  /**
   * Rights cut on what the agent built, by app window (`app:<folder>`) and by origin: they survive
   * the tab closing, so the agent does not get its rights back by relaunching the app or reopening its demo. Only the
   * user's grant lifts them.
   */
  private readonly builtCuts = new Map<string, Set<DevRight>>();
  /**
   * Origins whose content the agent or a harvest was shown, in any tab or none, newest last: a fact, not a grant (a one-time
   * read leaves no grant). Nothing clears it. shortcut: in memory only, a Ressac restart forgets it (a resumed conversation
   * still holds the text); capped at READ_ORIGINS_MAX, oldest out; persist it if hides after a restart matter.
   */
  private readonly readOrigins = new Set<string>();
  /** tab id → number of tools running */
  private readonly uses = new Map<string, number>();
  /**
   * session → what the user showed that discussion's agent (card « donnees-widget »): widget and action data, history,
   * composed addresses. Never another window's: a grant in one discussion answers no other. "" is the main token's.
   */
  private readonly widgetsData = new Map<string, Set<string>>();
  /**
   * session → site apps the user opened to that discussion's agent (pages and memory), and the hash of their
   * declaration when the card was shown (`empreinteLectureSite`; null if the browser gives none).
   */
  private readonly sitesRead = new Map<string, Map<string, string | null>>();
  /** Sessions that ended: their cards still up come down. shortcut: a few bytes per ended discussion, kept for the process's life. */
  private readonly endedSessions = new Set<string>();
  /** Withdrawals of the read grant per app (deletions): a card posted before one of them grants nothing. */
  private readonly siteRemovals = new Map<string, number>();
  /** tab id → origin the user pointed it on with @; kept across conversations, until closed (the outflow does not remember it). */
  private readonly shared = new Map<string, string>();
  /**
   * Tabs that showed the user's data (spec § 5.5), kept across conversations: for the capture, by the origin they showed
   * it on (a top-level navigation off it lifts it); for the dev tools, until closed (their buffers outlive the page).
   */
  private readonly captureCarriers = new Map<string, string | null>();
  private readonly devCarriers = new Set<string>();
  /**
   * Origin a carrier tab showed the user's data on → those carrier tabs: every tab on it locks its dev tools until the last
   * of them closes. A new discussion elsewhere never lifts it.
   */
  private readonly devCarrierOrigins = new Map<string, Set<string>>();
  /** tab id → origin whose dev tools the user unlocked on a carrier tab, for this conversation. */
  private readonly devUnlocks = new Map<string, string>();
  /**
   * session → tab id → origin: tabs the user pointed with @ in that discussion's message. Consent to read that tab in that
   * session only, on that origin; it outlives `reset()` (another session's start), never the session itself.
   */
  private readonly pointedTabs = new Map<string, Map<string, string>>();
  /** tab id → number of « couper » of its whole access: a @ queued before one of them grants nothing. Kept until closed. */
  private readonly wholeCuts = new Map<string, number>();
  /**
   * tab id → its origin at its last reported navigation, null once closed: a @ point made from an older snapshot (a message
   * queued while its discussion started) is dropped. shortcut: a closed tab's id stays here for the process's life (a few bytes each).
   */
  private readonly lastOrigin = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();
  private conversationNumber = 0;
  private readonly portBuilt: (port: number) => boolean;

  constructor(o: { portBuilt?: (port: number) => boolean } = {}) {
    this.portBuilt = o.portBuilt ?? portDemo;
  }

  private change(): void {
    for (const callback of [...this.listeners]) callback();
  }

  private qualify(url: string): boolean {
    if (!isLocal(url)) return false;
    const port = Number(new URL(url).port);
    return port > 0 && this.portBuilt(port);
  }

  private add<T>(m: Map<string, Set<T>>, id: string, v: T): void {
    const s = m.get(id) ?? new Set<T>();
    s.add(v);
    m.set(id, s);
  }

  private forget(id: string): void {
    this.permissions.delete(id);
    this.builtTabs.delete(id);
    this.rights.delete(id);
    this.denial.delete(id);
    this.cuts.delete(id);
    this.uses.delete(id);
    this.captureCarriers.delete(id);
    this.devCarriers.delete(id);
    this.devUnlocks.delete(id);
    for (const tabs of this.pointedTabs.values()) tabs.delete(id);
    for (const [org, tabs] of this.devCarrierOrigins) if (tabs.delete(id) && !tabs.size) this.devCarrierOrigins.delete(org);
  }

  /** Number of the current conversation: changes on every `reset()`. A reply from a past conversation is worth nothing. */
  get conversation(): number {
    return this.conversationNumber;
  }

  /**
   * What a card put up for `session` compares before and after the answer: it changes when that discussion ends, never
   * when another window starts one. Without a session (main token), on every `reset()`.
   */
  conversationOf(session: string | null): string {
    if (session === null) return `#${this.conversationNumber}`;
    return this.endedSessions.has(session) ? `${session}:ended` : session;
  }

  private dataOf(session: string | null): Set<string> {
    const k = session ?? "";
    const s = this.widgetsData.get(k) ?? new Set<string>();
    this.widgetsData.set(k, s);
    return s;
  }

  private sitesOf(session: string | null): Map<string, string | null> | undefined {
    return this.sitesRead.get(session ?? "");
  }

  /** Subscription to changes; returns the unsubscribe. */
  onChange(callback: () => void): () => void {
    this.listeners.add(callback);
    return () => void this.listeners.delete(callback);
  }

  /** Marks the tab as built by the agent (app window, or local demo on an agent port). */
  built(o: TabInfo): void {
    const org = origin(o.url);
    // A site app is never what the agent built (no rights by default), even served locally.
    if (!org || o.site !== undefined || !(o.app || this.qualify(o.url))) return;
    if (this.builtTabs.get(o.id) === org) return;
    this.builtTabs.set(o.id, org);
    this.change();
  }

  isBuilt(o: TabInfo): boolean {
    const org = origin(o.url);
    return org !== null && this.builtTabs.get(o.id) === org;
  }

  /** Keys under which a cut on a built one is kept: the app window, and the origin. */
  private builtKeys(id: string, org: string): string[] {
    return id.startsWith("app:") ? [id, org] : [org];
  }

  private isCutBuilt(id: string, org: string, d: DevRight): boolean {
    return this.cuts.get(id)?.has(d) === true || this.builtKeys(id, org).some((c) => this.builtCuts.get(c)?.has(d));
  }

  private rightsOf(id: string, org: string | null, built: boolean): DevRight[] {
    if (!org) return [];
    const grants = this.rights.get(id);
    return DEV_RIGHTS.filter(
      (d) => (grants?.origin === org && grants.list.has(d)) || (built && !this.isCutBuilt(id, org, d)),
    );
  }

  /** Development tool rights valid now for this tab; none on a site app without `session`'s grant. */
  devRights(o: TabInfo, session: string | null = null): DevRight[] {
    if (o.site !== undefined && !this.grantedSiteRead(o.site, o.hash, session)) return [];
    return this.rightsOf(o.id, origin(o.url), this.isBuilt(o));
  }

  /** Rights some discussion holds on this tab: the dev-tools buffers record for whichever asks. */
  devRightsAnywhere(o: TabInfo): DevRight[] {
    if (o.site === undefined) return this.devRights(o);
    const k = [...this.sitesRead.keys()].find((key) => this.grantedSiteRead(o.site!, o.hash, key || null));
    return k === undefined ? [] : this.devRights(o, k || null);
  }

  /** The user ticked `accordes` and left `refuses`: the latter are no longer askable until the user's next message. */
  grantDev(o: TabInfo, grants: DevRight[], refuses: DevRight[]): void {
    const org = origin(o.url);
    if (org) {
      const current = this.rights.get(o.id);
      const list = current?.origin === org ? current.list : new Set<DevRight>();
      for (const d of grants) {
        list.add(d);
        this.cuts.get(o.id)?.delete(d);
        for (const c of this.builtKeys(o.id, org)) this.builtCuts.get(c)?.delete(d);
      }
      this.rights.set(o.id, { origin: org, list: list });
    }
    for (const d of refuses) this.add(this.denial, o.id, d);
    this.change();
  }

  canAsk(id: string, d: DevRight): boolean {
    return !this.denial.get(id)?.has(d);
  }

  /** Cuts one right, or all (read included) if `d` is absent. */
  cut(id: string, d?: DevRight): void {
    const targets = d ? [d] : DEV_RIGHTS;
    const built = this.builtTabs.get(id);
    for (const c of targets) {
      this.rights.get(id)?.list.delete(c);
      this.add(this.cuts, id, c);
      if (built) for (const key of this.builtKeys(id, built)) this.add(this.builtCuts, key, c);
    }
    if (!d) {
      this.permissions.delete(id);
      this.wholeCuts.set(id, (this.wholeCuts.get(id) ?? 0) + 1);
      for (const tabs of this.pointedTabs.values()) tabs.delete(id);
    }
    this.change();
  }

  /** A tool starts (`true`) or ends (`false`) on the tab: drives the indicator's pulse. */
  use(id: string, active: boolean): void {
    const n = Math.max(0, (this.uses.get(id) ?? 0) + (active ? 1 : -1));
    if (n) this.uses.set(id, n);
    else this.uses.delete(id);
    this.change();
  }

  /** The agent (or a harvest whose text may reach a model) was shown content of `url`'s origin. */
  shown(url: string): void {
    const org = origin(url);
    if (!org) return;
    const fresh = !this.readOrigins.delete(org);
    this.readOrigins.add(org);
    if (this.readOrigins.size > READ_ORIGINS_MAX) this.readOrigins.delete(this.readOrigins.values().next().value!);
    if (fresh) this.change();
  }

  /** Every origin `shown` kept, oldest first. */
  readOn(): string[] {
    return [...this.readOrigins];
  }

  /** Tabs on which the agent has read access, a right, or a running tool. */
  state(): Record<string, TabAccessState> {
    const pointed = new Set([...this.pointedTabs.values()].flatMap((tabs) => [...tabs.keys()]));
    const ids = new Set([...this.permissions.keys(), ...pointed, ...this.builtTabs.keys(), ...this.rights.keys(), ...this.uses.keys()]);
    const r: Record<string, TabAccessState> = {};
    for (const id of ids) {
      const built = this.builtTabs.has(id);
      // A tab pointed with @ reads in one discussion: shown as read all the same, so its badge and « couper » are there.
      const reading = this.permissions.has(id) || pointed.has(id);
      const rights = this.rightsOf(id, this.rights.get(id)?.origin ?? this.builtTabs.get(id) ?? null, built);
      const running = this.uses.has(id);
      if (reading || rights.length || running) r[id] = { read: reading, rights: rights, built: built, running: running };
    }
    return r;
  }

  private allow(o: TabInfo): boolean {
    // A site app window only opens through the app's grant (accorderLectureSite), never through an origin.
    if (o.site !== undefined) return false;
    const org = origin(o.url);
    if (!org || this.permissions.get(o.id) === org) return false;
    this.permissions.set(o.id, org);
    return true;
  }

  /** The user authorized reading: the badge follows. */
  grant(o: TabInfo): void {
    if (this.allow(o)) this.change();
  }

  /** The user sent the agent a message: refused rights are askable again. It gives no tab. */
  userSpoke(): void {
    this.denial.clear();
    this.change();
  }

  tabOpenedByAgent(o: TabInfo): void {
    // Only what the agent serves (its app ports, its app windows): another local port is the user's (a dev
    // server, an admin page) and asks like any site.
    if (this.qualify(o.url) || (o.app && isLocal(o.url))) this.allow(o);
    this.built(o);
    this.change();
  }

  /** The agent navigated a tab it had access to itself: access follows on the same site or to one of its apps. */
  navigationByAgent(id: string, url: string): void {
    const org = origin(url);
    this.lastOrigin.set(id, org);
    this.leaveOrigin(id, org);
    if (org && this.qualify(url)) this.builtTabs.set(id, org);
    if (this.permissions.has(id)) {
      if (org && (org === this.permissions.get(id) || this.qualify(url))) this.permissions.set(id, org);
      else this.permissions.delete(id);
    }
    this.change();
  }

  /** Development rights and the « built » mark do not survive an origin change. */
  private leaveOrigin(id: string, org: string | null): void {
    if (this.rights.get(id)?.origin !== org) this.rights.delete(id);
    if (this.devUnlocks.get(id) !== org) this.devUnlocks.delete(id);
    if (this.builtTabs.get(id) !== org) this.builtTabs.delete(id);
    for (const tabs of this.pointedTabs.values()) if (tabs.get(id) !== org) tabs.delete(id);
  }

  /** Navigation done by the user: changing site removes the authorization. */
  tabNavigated(id: string, url: string): void {
    const org = origin(url);
    this.lastOrigin.set(id, org);
    if (this.permissions.get(id) !== org) this.permissions.delete(id);
    if (this.captureCarriers.has(id) && this.captureCarriers.get(id) !== org) this.captureCarriers.delete(id);
    this.leaveOrigin(id, org);
    this.change();
  }

  /**
   * The user gave this tab to session `session`: pointed with @ in its message (the host checked it is a real, readable tab),
   * or `fromCard`, answered « Toujours pour cet onglet » on its read card (not exempt from the outflow: the agent asked for it).
   */
  pointTab(session: string, o: TabInfo, fromCard = false): void {
    const org = origin(o.url);
    // A site app reads only through its app's grant.
    if (!org || o.site !== undefined) return;
    // The tab moved or closed since the host listed it.
    if (this.lastOrigin.has(o.id) && this.lastOrigin.get(o.id) !== org) return;
    const tabs = this.pointedTabs.get(session) ?? new Map<string, string>();
    tabs.set(o.id, org);
    if (!fromCard) this.shared.set(o.id, org);
    this.pointedTabs.set(session, tabs);
    this.change();
  }

  /** Session `session` may read `o` because its user pointed it there, and it is still on that origin. */
  pointed(session: string, o: TabInfo): boolean {
    const org = origin(o.url);
    return o.site === undefined && org !== null && this.pointedTabs.get(session)?.get(o.id) === org;
  }

  /** How many times the user cut this tab's whole access (« couper »). */
  readCuts(id: string): number {
    return this.wholeCuts.get(id) ?? 0;
  }

  /** The session closed: what was pointed and granted in it goes, and its cards still up come down. */
  dropSession(session: string): void {
    this.pointedTabs.delete(session);
    this.widgetsData.delete(session);
    this.sitesRead.delete(session);
    this.endedSessions.add(session);
    this.change();
  }

  /** The user pointed this tab with @ (`pointTab`), on the site of `url`, in this conversation or an earlier one. */
  sharedByUser(id: string, url: string): boolean {
    const org = origin(url);
    return org !== null && this.shared.get(id) === org;
  }

  tabClosed(id: string): void {
    this.shared.delete(id);
    this.wholeCuts.delete(id);
    this.lastOrigin.set(id, null);
    this.forget(id);
    this.change();
  }

  /**
   * A site app (`o.site`) is read only with its grant, whatever the origin of its page: an
   * authorization given to a tab of the same domain does not open it.
   */
  canRead(o: TabInfo, session: string | null = null): boolean {
    if (o.site !== undefined) return this.grantedSiteRead(o.site, o.hash, session);
    const org = origin(o.url);
    return org !== null && this.permissions.get(o.id) === org;
  }

  /** The tab shows the user's data now: its capture and dev tools lock (spec § 5.5). */
  markCarrier(o: TabInfo): void {
    const org = origin(o.url);
    this.captureCarriers.set(o.id, org);
    this.devCarriers.add(o.id);
    if (org) this.add(this.devCarrierOrigins, org, o.id);
  }

  captureLocked(id: string): boolean {
    return this.captureCarriers.has(id);
  }

  devLocked(o: TabInfo): boolean {
    const org = origin(o.url);
    const carrier = this.devCarriers.has(o.id) || (org !== null && this.devCarrierOrigins.has(org));
    return carrier && (org === null || this.devUnlocks.get(o.id) !== org);
  }

  /** The user unlocked this tab's dev tools on its current origin in this conversation. */
  devUnlocked(o: TabInfo): boolean {
    const org = origin(o.url);
    return org !== null && this.devUnlocks.get(o.id) === org;
  }

  /** The user unlocked the dev tools of this carrier tab on its current origin, until the next conversation. */
  unlockDev(o: TabInfo): void {
    const org = origin(o.url);
    if (org) this.devUnlocks.set(o.id, org);
    this.change();
  }

  /** The user shows `session`'s agent the data of this widget with an account, until that discussion ends. */
  grantWidgetData(id: string, session: string | null = null): void {
    this.dataOf(session).add(id);
    this.change();
  }

  widgetDataGranted(id: string, session: string | null = null): boolean {
    return this.widgetsData.get(session ?? "")?.has(id) === true;
  }

  /** The widget's code changed under a new grant: no discussion's « oui » covers what it harvests any more. */
  dropWidgetData(id: string): void {
    let dropped = false;
    for (const s of this.widgetsData.values()) dropped = s.delete(id) || dropped;
    if (dropped) this.change();
  }

  /** As for a widget, with a separate key: granting an action's results does not grant those of a widget of the same name. */
  grantActionData(id: string, session: string | null = null): void {
    this.grantWidgetData(`action:${id}`, session);
  }

  actionDataGranted(id: string, session: string | null = null): boolean {
    return this.widgetDataGranted(`action:${id}`, session);
  }

  /** The user shows `session`'s agent their history and bookmarks (card « donnees-widget », kind history). */
  grantHistory(session: string | null = null): void {
    this.grantWidgetData("history:", session);
  }

  historyGranted(session: string | null = null): boolean {
    return this.widgetDataGranted("history:", session);
  }

  /** The user lets `session`'s agent open a web address it composed, outside a search. */
  grantAddress(url: string, session: string | null = null): void {
    this.grantWidgetData(`address:${url}`, session);
  }

  addressGranted(url: string, session: string | null = null): boolean {
    return this.widgetDataGranted(`address:${url}`, session);
  }

  /**
   * The user opens the site app `id` to `session`'s agent (its pages and memory), until that discussion ends, as
   * the card showed it (`empreinte` of its declaration): a different hash afterwards does not count.
   */
  grantSiteRead(id: string, hash?: string, session: string | null = null): void {
    const e = hash ?? null;
    const sites = this.sitesOf(session) ?? new Map<string, string | null>();
    if (sites.has(id) && sites.get(id) === e) return;
    sites.set(id, e);
    this.sitesRead.set(session ?? "", sites);
    this.change();
  }

  /** Does the app's read grant hold for `session`, for the declaration hash `empreinte` (today's)? */
  grantedSiteRead(id: string, hash?: string, session: string | null = null): boolean {
    const sites = this.sitesOf(session);
    return sites !== undefined && sites.has(id) && sites.get(id) === (hash ?? null);
  }

  /**
   * The site app is deleted: its read grant lapses in every discussion, and its cards still pending (all conversations)
   * are withdrawn and count as denials. An app recreated with the same id asks for the card again.
   */
  removeSiteRead(id: string): void {
    for (const sites of this.sitesRead.values()) sites.delete(id);
    this.siteRemovals.set(id, this.siteReadRemovals(id) + 1);
    this.change();
  }

  /** Number of withdrawals of the app's read grant: a card reads it when posted. */
  siteReadRemovals(id: string): number {
    return this.siteRemovals.get(id) ?? 0;
  }

  /**
   * New conversation: no more tab authorizations, denials or unlocks, nor the main token's grants (a discussion's own go
   * with `dropSession`). The user's cuts and the data locks stay: a discussion starting in another window must not give
   * them back to a running one. The « built » marks stay: they belong to the tab.
   */
  reset(): void {
    this.permissions.clear();
    this.rights.clear();
    this.denial.clear();
    this.widgetsData.delete("");
    this.sitesRead.delete("");
    this.devUnlocks.clear();
    this.conversationNumber++;
    this.change();
  }
}
