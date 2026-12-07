import { DEFAULT_PROFILE, type BrowserState, type Decision, type ProfileId } from "../../shared/model";
import { putInBatches, type SyncRecord } from "../../shared/sync";
import type { SitePermissions } from "./site-permissions";

/** An unready engine (re-reading after a lost seal key) is asked again after this, its poll period: it says nothing when done. */
const RETRY_MS = 5000;
/** Ten minutes of retries in a row, then only `sync.changed` and the gate's changes bring a reconcile. */
const RETRIES = 120;
const KIND = "site-permission";
/** The decisions kept per site; `screen-share` and `open-app` are asked every time, never kept. */
export const SYNCED_PERMISSIONS: readonly string[] = ["media-camera", "media-micro", "notifications", "geolocation", "drm", "midi"];
const PROFILE = /^[A-Za-z0-9_-]{1,64}$/;

const webOrigin = (x: string) => {
  try {
    const u = new URL(x);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === x;
  } catch {
    return false;
  }
};
const decision = (x: unknown): x is Decision => x === "allow" || x === "deny";

/** `<profile>|<origin>|<permission>`, from the module's `"<origin> <permission>"` key. */
export const permissionRecordId = (profile: string, key: string) => {
  const i = key.lastIndexOf(" ");
  return `${profile}|${key.slice(0, i)}|${key.slice(i + 1)}`;
};
/** The profile and the module's key of a record id within the bounds; else null. */
export function parsePermissionRecordId(id: unknown): { profile: string; key: string } | null {
  if (typeof id !== "string" || id.length > 256) return null;
  const a = id.indexOf("|"), b = id.lastIndexOf("|");
  const profile = id.slice(0, a), origin = id.slice(a + 1, b), perm = id.slice(b + 1);
  return a > 0 && b > a && PROFILE.test(profile) && webOrigin(origin) && SYNCED_PERMISSIONS.includes(perm) ? { profile, key: `${origin} ${perm}` } : null;
}
/** A record's data: exactly `{ value: "allow" | "deny" }`; else null. */
export function validPermissionRecord(data: unknown): Decision | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  return Object.keys(d).length === 1 && decision(d.value) ? d.value : null;
}

const putOf = (profile: string, key: string, value: Decision) => ({ kind: KIND, id: permissionRecordId(profile, key), data: { value } });
const tombOf = (id: string) => ({ kind: KIND, id, del: true as const });
type Change = ReturnType<typeof putOf> | ReturnType<typeof tombOf>;
type Vault = { live: Map<string, Decision>; dead: Set<string> };
const failed = (what: string) => (e: unknown) => console.error(`[ressac] permissions sync: ${what} failed:`, (e as Error)?.name);

/**
 * Ressac's site decisions of synced profiles ↔ the vault's `site-permission` records, one per (profile, origin,
 * permission). One promise chain runs the reconcile, the local changes and the arrivals in turn. Nothing moves while the
 * gate is shut, nor into a profile whose container does not exist here yet (sync creates none). A decision missing from
 * the vault is never a deletion: only « Oublier » or a removed profile tombstones. At the link, allow against deny is
 * deny on both sides. Values are never logged.
 */
export function createPermissionsSync(o: {
  request(method: string, params?: unknown): Promise<unknown>;
  perms: Pick<SitePermissions, "ready" | "unread" | "decisions" | "write" | "onChanged">;
  /** The profile's Firefox container exists here (the default profile's always does). */
  hasContainer(profile: ProfileId): boolean;
  /** Where the last looks outlive a restart (a small JSON file in the data dir: origins and decisions, no secret). */
  looks?: { read(): Promise<string | null>; write(text: string): Promise<void> };
  state(): BrowserState;
  setTimer?: typeof setTimeout;
}) {
  const setTimer = o.setTimer ?? setTimeout;
  let chain: Promise<void> = Promise.resolve();
  // Each pass ends by saving the looks it left.
  const run = (f: () => Promise<void>) => (chain = chain.then(f).catch(failed("a pass")).finally(persist));
  /**
   * Per profile, each synced decision as the vault was last told or as the bridge last wrote it, at a look with the
   * gate open. A decision differing from it is a real local one; a key gone from it is a local « Oublier » not sent yet.
   * No look (the link, a restart): the next pass on the profile is the merge.
   */
  const lastLocal = new Map<string, Map<string, Decision>>();
  /** Record ids of removed profiles' decisions, made under the current link: kept across a shut gate until sent. */
  const removed = new Set<string>();
  let retrying = false;
  let retries = 0;
  const later = () => {
    if (retrying || retries >= RETRIES) return;
    retrying = true;
    retries++;
    setTimer(() => {
      retrying = false;
      void run(reconcileAll);
    }, RETRY_MS);
  };
  let linked = o.state().syncLinked;
  let written = "";
  let saving: Promise<void> = Promise.resolve();
  /** The looks and the removed profiles' tombstones, under the link they belong to; written only when they changed. */
  const persist = () => {
    if (!o.looks) return;
    const text = JSON.stringify({ vaultId: linked, looks: Object.fromEntries([...lastLocal].map(([p, m]) => [p, Object.fromEntries(m)])), removed: [...removed] });
    if (text === written) return;
    written = text;
    saving = saving.then(() => o.looks!.write(text)).catch(failed("saving the looks"));
  };
  /** A restart under the same link keeps its looks: only a link (or none saved) merges with deny winning. */
  const loaded: Promise<void> = Promise.all([o.looks?.read() ?? null, o.perms.ready])
    .then(([text]) => {
      if (!text || !linked) return;
      const d = JSON.parse(text) as { vaultId?: unknown; looks?: Record<string, Record<string, unknown>>; removed?: unknown };
      if (d?.vaultId !== linked || o.state().syncLinked !== linked) return;
      for (const [p, looks] of Object.entries(d.looks ?? {})) {
        // A file lost or unreadable since: its looks would read as « Oublier » everywhere; it merges as at a link instead.
        if (!PROFILE.test(p) || !looks || typeof looks !== "object" || lastLocal.has(p) || o.perms.unread.has(p)) continue;
        lastLocal.set(p, new Map(Object.entries(looks).filter((e): e is [string, Decision] => decision(e[1]) && parsePermissionRecordId(permissionRecordId(p, e[0]))?.key === e[0])));
      }
      if (Array.isArray(d.removed)) for (const id of d.removed) if (parsePermissionRecordId(id)) removed.add(id);
      written = text;
    })
    .catch(failed("reading the looks"));
  /** At every entry, synchronously: a link change clears what belonged to the old link, so the next link merges both ways. */
  const follow = () => {
    if (o.state().syncLinked === linked) return;
    linked = o.state().syncLinked;
    lastLocal.clear();
    removed.clear();
    persist();
  };
  /** The default profile and every public space's: a profile only private spaces use, and a site app's, stay here. */
  const synced = () => new Set([DEFAULT_PROFILE, ...o.state().spaces.filter((s) => !s.private && !s.profile.startsWith("site-")).map((s) => s.profile)]);
  /** The profile's decisions that may sync (a kept permission, a web origin, an id within bounds). */
  const local = (profile: string) => new Map(Object.entries(o.perms.decisions(profile)).filter(([k]) => parsePermissionRecordId(permissionRecordId(profile, k))?.key === k));

  async function vault(): Promise<Vault | null> {
    await Promise.all([o.perms.ready, loaded]);
    const r = (await o.request("sync.records", { kinds: [KIND] }).catch(() => null)) as { vaultId: string; records: SyncRecord[] } | null | "unready";
    if (r === "unready") later();
    if (!r || r === "unready") return null;
    const st = o.state();
    if (st.syncSpacesChoice || st.syncLinked !== r.vaultId) return null;
    const live = new Map<string, Decision>(), dead = new Set<string>();
    for (const rec of r.records) {
      if (rec.kind !== KIND || !parsePermissionRecordId(rec.id)) continue;
      if (rec.del) dead.add(rec.id);
      else {
        const d = validPermissionRecord(rec.data);
        if (d) live.set(rec.id, d);
      }
    }
    return { live, dead };
  }
  /**
   * Puts the changes and records `next` as the profile's last look; on failure (same link only) the keys they carried
   * get back their old look, so the next pass sees them as local decisions or « Oublier » again.
   */
  const send = async (profile: string, changes: Change[], next: Map<string, Decision>) => {
    const old = lastLocal.get(profile);
    lastLocal.set(profile, next);
    if (!changes.length) return;
    const at = linked;
    try {
      await putInBatches(o.request, changes);
    } catch (e) {
      if (o.state().syncLinked === at && lastLocal.get(profile) === next)
        for (const c of changes) {
          const k = parsePermissionRecordId(c.id)!.key, was = old?.get(k);
          if (was === undefined) next.delete(k);
          else next.set(k, was);
        }
      throw e;
    }
  };
  /** Removed profiles' tombstones the vault still holds alive; on failure (same link only) they wait for the next pass. */
  const sendRemoved = async (v: Vault) => {
    const ids = [...removed];
    removed.clear();
    const at = linked;
    await putInBatches(o.request, ids.filter((id) => v.live.has(id)).map(tombOf)).catch((e) => {
      if (o.state().syncLinked === at) for (const id of ids) removed.add(id);
      throw e;
    });
  };

  /** Both sides of one profile merged (the link, a restart, a first pass on it). Synchronous between the read and the write. */
  async function reconcile(v: Vault, profile: string) {
    if (!o.hasContainer(profile)) return;
    const rid = (k: string) => permissionRecordId(profile, k);
    const seen = lastLocal.get(profile);
    const here = local(profile);
    const writes: Record<string, Decision | null> = {};
    const after = new Map<string, Decision>();
    const changes: Change[] = [];
    // « Oublier » here since the last look (the gate was shut): tombstoned, never written back.
    const forgotten = seen ? [...seen.keys()].filter((k) => !here.has(k)) : [];
    for (const [k, d] of here) {
      const x = v.live.get(rid(k)), was = seen?.get(k);
      // Forgotten elsewhere, and not decided again here since the last look (a restart, the link: no look, it goes).
      if (v.dead.has(rid(k)) && (!seen || was === d)) writes[k] = null;
      else if (x === d) after.set(k, d);
      // Here only (absence is no deletion), or decided here since the last look: it goes.
      else if (x === undefined || (was !== undefined && was !== d)) changes.push(putOf(profile, k, d)), after.set(k, d);
      // Not edited here since the last look: the vault moved on, its version.
      else if (was === d) (writes[k] = x), after.set(k, x);
      // No look yet (the link, a restart): allow against deny is deny on both sides.
      else if (d === "deny") changes.push(putOf(profile, k, d)), after.set(k, d);
      else (writes[k] = "deny"), after.set(k, "deny");
    }
    for (const [id, x] of v.live) {
      const p = parsePermissionRecordId(id)!;
      if (p.profile === profile && !here.has(p.key) && !forgotten.includes(p.key)) (writes[p.key] = x), after.set(p.key, x);
    }
    for (const k of forgotten) if (v.live.has(rid(k))) changes.push(tombOf(rid(k)));
    const written = Object.keys(writes).length ? o.perms.write(profile, writes) : null;
    await send(profile, changes, after);
    await written;
  }

  async function reconcileAll() {
    const v = await vault();
    if (!v) return;
    retries = 0;
    const profiles = synced();
    // A profile leaving the synced set just stops syncing: what it forgets meanwhile is never sent.
    for (const p of lastLocal.keys()) if (!profiles.has(p)) lastLocal.delete(p);
    await sendRemoved(v);
    for (const p of profiles) await reconcile(v, p);
  }

  /** A local decision or « Oublier »: decisions new or changed since the last look go, keys gone since are tombstoned. */
  async function out(profile: string) {
    if (!synced().has(profile)) return;
    // Gate shut: the next reconcile covers it (the last look still holds the old copies).
    const v = await vault();
    if (!v) return;
    const seen = lastLocal.get(profile);
    // No look under this link yet: the merge, so a local allow never overrides the vault's deny unseen.
    if (!seen) return reconcile(v, profile);
    const here = local(profile);
    const changes: Change[] = [];
    for (const [k, d] of here) if (seen.get(k) !== d && v.live.get(permissionRecordId(profile, k)) !== d) changes.push(putOf(profile, k, d));
    for (const k of seen.keys()) if (!here.has(k) && v.live.has(permissionRecordId(profile, k))) changes.push(tombOf(permissionRecordId(profile, k)));
    await send(profile, changes, here);
  }

  async function apply(records: SyncRecord[]) {
    const byProfile = new Map<string, SyncRecord[]>();
    const profiles = synced();
    for (const rec of records) {
      const id = parsePermissionRecordId(rec.id);
      if (id && profiles.has(id.profile)) byProfile.set(id.profile, [...(byProfile.get(id.profile) ?? []), rec]);
    }
    if (!byProfile.size) return;
    const v = await vault();
    if (!v) return;
    for (const [profile, recs] of byProfile) {
      // No container yet: they wait in the vault for a reconcile once it exists.
      if (!o.hasContainer(profile)) continue;
      const seen = lastLocal.get(profile);
      // No look under this link yet: the merge decides, not the record.
      if (!seen) {
        await reconcile(v, profile);
        continue;
      }
      const here = local(profile);
      const writes: Record<string, Decision | null> = {};
      for (const rec of recs) {
        const k = parsePermissionRecordId(rec.id)!.key;
        // The vault's current copy, not the record: a pass ahead in the chain may have put a newer one since.
        if (rec.del) {
          if (v.dead.has(rec.id) && here.has(k) && seen.get(k) === here.get(k)) writes[k] = null;
          continue;
        }
        const x = v.live.get(rec.id), l = here.get(k), was = seen.get(k);
        // Not in the vault (invalid, or gone since); or forgotten here, its tombstone not sent yet.
        if (x === undefined || (l === undefined && was !== undefined)) continue;
        // Same, or decided here since the last look (its pass puts it, the engine orders the two); else the engine's version wins.
        if (l !== undefined && (l === x || was !== l)) continue;
        writes[k] = x;
      }
      if (!Object.keys(writes).length) continue;
      const next = new Map(seen);
      for (const [k, d] of Object.entries(writes)) d ? next.set(k, d) : next.delete(k);
      const written = o.perms.write(profile, writes);
      await send(profile, [], next);
      await written;
    }
  }

  o.perms.onChanged((profile, gone) => {
    follow();
    if (!gone) return void run(() => out(profile));
    // A removed profile: its decisions synced under this link are tombstoned (it has left the synced set by now).
    const seen = lastLocal.get(profile);
    lastLocal.delete(profile);
    if (!seen || !linked) return persist();
    for (const k of seen.keys()) removed.add(permissionRecordId(profile, k));
    persist();
    void run(async () => {
      const v = await vault();
      if (v) await sendRemoved(v);
    });
  });

  return {
    /** At start, on each `sync.changed`, when the link or the synced profiles change: both sides merged. */
    refresh() {
      follow();
      return run(reconcileAll);
    },
    /** The host's `sync.apply`: other devices' decisions written here and into Firefox. */
    arrived(records: SyncRecord[]): Promise<void> {
      follow();
      const mine = records.filter((r) => r.kind === KIND);
      return mine.length ? run(() => apply(mine)) : Promise.resolve();
    },
  };
}
