import type { BrowserState } from "../../shared/model";
import { putInBatches, type SyncRecord } from "../../shared/sync";
import { CONNECTIONS_ORIGIN } from "../passwords/settings";

/** A saved login as the `login` record carries it (its id is the login's guid). */
export type LoginData = {
  origin: string;
  formActionOrigin: string | null;
  httpRealm: string | null;
  username: string;
  password: string;
  usernameField: string;
  passwordField: string;
  timeCreated: number;
  timePasswordChanged: number;
};
export type LocalLogin = LoginData & { guid: string };

/** Local changes go out at most once a second. */
export const LOGINS_FLUSH_MS = 1000;
/** An unready engine (re-reading after a lost seal key) or a failed write is tried again after this, the engine's poll period: it says nothing when a re-read is done. */
const RETRY_MS = 5000;
/** Ten minutes of retries in a row, then only `sync.changed` and the gate's changes bring a reconcile. */
const RETRIES = 120;
/** Firefox's refusal of a login whose twin it holds (LoginHelper.createLoginAlreadyExistsError). */
export const LOGIN_EXISTS = "This login already exists.";
const KEYS = ["origin", "formActionOrigin", "httpRealm", "username", "password", "usernameField", "passwordField", "timeCreated", "timePasswordChanged"] as const;

const str = (x: unknown, max: number): x is string => typeof x === "string" && x.length <= max;
const webOrigin = (x: unknown): x is string => {
  if (!str(x, 2048)) return false;
  try {
    const u = new URL(x);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === x;
  } catch {
    return false;
  }
};
const time = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0;

/** A login record's data within Firefox's own forms and the bounds below, with exactly its keys; else null. */
export function validLogin(data: unknown): LoginData | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (Object.keys(d).length !== KEYS.length || !KEYS.every((k) => Object.hasOwn(d, k))) return null;
  const { origin, formActionOrigin: form, httpRealm: realm } = d;
  if (!webOrigin(origin) || origin === CONNECTIONS_ORIGIN) return null;
  // Firefox stores « javascript: » as the action origin of a form sent by script (LoginHelper.getLoginOrigin).
  if (form !== null && form !== "" && form !== "javascript:" && !webOrigin(form)) return null;
  if (realm !== null && !str(realm, 1024)) return null;
  if ((form === null) === (realm === null)) return null;
  if (!str(d.username, 1024) || !str(d.password, 4096) || !d.password || !str(d.usernameField, 256) || !str(d.passwordField, 256)) return null;
  // 0 is « unknown »: Firefox would stamp now on write, and the echo would differ from the record.
  if (!time(d.timeCreated) || !time(d.timePasswordChanged) || !d.timeCreated || !d.timePasswordChanged) return null;
  return Object.fromEntries(KEYS.map((k) => [k, d[k]])) as LoginData;
}
export const validGuid = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9{}_-]{1,64}$/.test(id);

/** Two logins under this key and different guids are one login twice: they fold. */
export const loginKey = (d: LoginData) => `${d.origin}\n${d.httpRealm ?? ""}\n${d.username}`;
/** The fold's winner: the later password change, then the smaller guid (the same answer on every device). */
export const pickLogin = (a: LocalLogin, b: LocalLogin): LocalLogin =>
  a.timePasswordChanged !== b.timePasswordChanged ? (a.timePasswordChanged > b.timePasswordChanged ? a : b) : a.guid < b.guid ? a : b;

const dataOf = (l: LocalLogin): LoginData => Object.fromEntries(KEYS.map((k) => [k, l[k]])) as LoginData;
const same = (a: LoginData, b: LoginData) => KEYS.every((k) => a[k] === b[k]);
const putOf = (l: LocalLogin) => ({ kind: "login", id: l.guid, data: dataOf(l) });
const tombOf = (id: string) => ({ kind: "login", id, del: true as const });
type Change = ReturnType<typeof putOf> | ReturnType<typeof tombOf>;
const failed = (what: string) => (e: unknown) => console.error(`[ressac] login sync: ${what} failed:`, (e as Error)?.name);

/**
 * Firefox's saved logins ↔ the vault's `login` records, one per guid. One promise chain runs the reconcile, the flush
 * of local changes and the arrivals in turn. Nothing moves while the gate is shut (not linked to this vault, a merge
 * choice pending, the engine unready) or a primary password locks the store. A login missing from the vault is never
 * a deletion: only a local remove signal or a fold tombstones. Values are never logged.
 */
export function createLoginsSync(o: {
  request(method: string, params?: unknown): Promise<unknown>;
  logins: { syncAll(): Promise<LocalLogin[]>; syncPut(l: LocalLogin): Promise<void>; remove(guid: string): Promise<void>; primaryPassword(): boolean };
  state(): BrowserState;
  setTimer?: typeof setTimeout;
}) {
  const setTimer = o.setTimer ?? setTimeout;
  let chain: Promise<void> = Promise.resolve();
  const run = (f: () => Promise<void>) => (chain = chain.then(f).catch(failed("a pass")));
  const marked = new Set<string>();
  /** Local removes not tombstoned yet, made under the current link: kept across a shut gate (guids only), so the reconcile does not write them back. */
  const removed = new Set<string>();
  /** What the bridge last wrote here per guid: a login equal to it is no local edit (its signal, or the vault moved on since). */
  const applied = new Map<string, LoginData>();
  let timer = false;
  let retrying = false;
  let retries = 0;
  let failures = 0;
  const later = () => {
    if (retrying || retries >= RETRIES) return;
    retrying = true;
    retries++;
    // The reconcile covers what was dropped meanwhile (arrivals, marks).
    setTimer(() => {
      retrying = false;
      void run(reconcile);
    }, RETRY_MS);
  };
  let linked = o.state().syncLinked;
  let secrets = o.state().syncSecrets;
  /** A primary password at the last look: a removal signalled then is no user delete (Firefox's reset empties the store after clearing it). */
  let locked = o.logins.primaryPassword();
  /** Called at every entry, synchronously: a link change (store listener → refresh) clears what belonged to the old link, so the next link merges both ways and its dates decide. */
  const follow = () => {
    if (o.state().syncLinked === linked && o.state().syncSecrets === secrets) return;
    linked = o.state().syncLinked;
    secrets = o.state().syncSecrets;
    removed.clear();
    applied.clear();
  };
  const ours = (l: LocalLogin) => {
    const a = applied.get(l.guid);
    return !!a && same(l, a);
  };

  /** The vault's logins and tombstones when the gate is open, else null. */
  async function vault(): Promise<{ live: Map<string, LocalLogin>; dead: Set<string> } | null> {
    locked = o.logins.primaryPassword();
    if (locked) return null;
    const r = (await o.request("sync.records", { kinds: ["login"] }).catch(() => null)) as { vaultId: string; records: SyncRecord[] } | null | "unready";
    if (r === "unready") later();
    if (!r || r === "unready") return null;
    const st = o.state();
    // Passwords and the passport move only when this device's box says so.
    if (st.syncSpacesChoice || st.syncLinked !== r.vaultId || !st.syncSecrets) return null;
    const live = new Map<string, LocalLogin>(), dead = new Set<string>();
    for (const rec of r.records) {
      if (rec.kind !== "login" || !validGuid(rec.id)) continue;
      if (rec.del) dead.add(rec.id);
      else {
        const d = validLogin(rec.data);
        if (d) live.set(rec.id, { ...d, guid: rec.id });
      }
    }
    return { live, dead };
  }
  /** Firefox's logins that may sync, by guid (an invalid one is never put). */
  const locals = async () => new Map((await o.logins.syncAll()).flatMap((l) => (validGuid(l.guid) && validLogin(dataOf(l)) ? [[l.guid, { ...dataOf(l), guid: l.guid }] as const] : [])));
  const remove = (guid: string) => {
    applied.delete(guid);
    return o.logins.remove(guid).catch(failed("a remove"));
  };
  /** Puts the changes; on failure the removes they carried wait for the next flush or reconcile. */
  const send = (changes: Change[], gone: string[] = []) => {
    const at = linked;
    return putInBatches(o.request, changes).catch((e) => {
      // Relinked meanwhile: the old link's removes are not the new vault's.
      if (o.state().syncLinked === at) for (const g of gone) removed.add(g);
      throw e;
    });
  };
  const write = async (x: LocalLogin) => {
    await o.logins.syncPut(x);
    applied.set(x.guid, dataOf(x));
  };
  const writeFailed = (e: unknown) => {
    failed("a write")(e);
    failures++;
    later();
  };

  /** Writes a vault login here; Firefox refusing it as a twin of a local login folds the two. */
  async function adopt(x: LocalLogin, live: Map<string, LocalLogin>, changes: Change[]) {
    try {
      return await write(x);
    } catch (e) {
      // Only Firefox's twin refusal folds; anything else is tried again later.
      if ((e as Error)?.message !== LOGIN_EXISTS) return writeFailed(e);
      const twin = [...(await locals()).values()].find((l) => l.guid !== x.guid && loginKey(l) === loginKey(x));
      if (!twin) return writeFailed(e);
      if (pickLogin(x, twin) === twin) {
        changes.push(tombOf(x.guid));
        const copy = live.get(twin.guid);
        if (!copy || !same(copy, twin)) changes.push(putOf(twin));
        return;
      }
      changes.push(tombOf(twin.guid));
      await remove(twin.guid);
      await write(x).catch(writeFailed);
    }
  }

  async function reconcile() {
    const v = await vault();
    if (!v) return;
    const start = failures;
    const local = await locals();
    const changes: Change[] = [];
    // Removed here while the gate was shut: tombstoned, and out of the vault-only list (never written back).
    const gone = [...removed].filter((g) => !local.has(g));
    removed.clear();
    for (const g of gone) if (v.live.delete(g)) changes.push(tombOf(g));
    const take: LocalLogin[] = [];
    const localOnly: LocalLogin[] = [];
    for (const l of local.values()) {
      const x = v.live.get(l.guid);
      if (v.dead.has(l.guid)) await remove(l.guid);
      else if (!x) localOnly.push(l);
      else if (same(l, x)) continue;
      // Written by the bridge, the vault moved on since: the vault's.
      else if (ours(l)) take.push(x);
      // A local edit waiting for its flush: it goes then.
      else if (marked.has(l.guid)) continue;
      // The same login changed on both sides (missed signals, the link): the later password change, the vault's on a tie.
      else if (l.timePasswordChanged > x.timePasswordChanged) changes.push(putOf(l));
      else take.push(x);
    }
    const vaultOnly = [...v.live.values()].filter((x) => !local.has(x.guid));
    const folded = new Set<string>();
    for (const l of localOnly) {
      const twin = vaultOnly.find((x) => !folded.has(x.guid) && loginKey(x) === loginKey(l));
      if (!twin) {
        changes.push(putOf(l));
        continue;
      }
      folded.add(twin.guid);
      if (pickLogin(l, twin) === l) changes.push(putOf(l), tombOf(twin.guid));
      else {
        changes.push(tombOf(l.guid));
        // Removed before the winner is added: Firefox would refuse it as a twin.
        await remove(l.guid);
        take.push(twin);
      }
    }
    for (const x of vaultOnly) if (!folded.has(x.guid)) take.push(x);
    for (const x of take) await adopt(x, v.live, changes);
    await send(changes, gone);
    if (failures === start) retries = 0;
  }

  async function flush() {
    timer = false;
    const mods = [...marked], gone = [...removed];
    marked.clear();
    removed.clear();
    // Gate shut: the marks go (the next reconcile covers them), the removes wait for it.
    const v = await vault();
    if (!v) return void gone.forEach((g) => removed.add(g));
    const local = await locals();
    const changes: Change[] = [];
    for (const g of mods) {
      const l = local.get(g), x = v.live.get(g);
      // Equal to what the bridge wrote (the echo, even if the vault moved on) or to the vault's copy: no local edit.
      if (l && !ours(l) && (!x || !same(l, x))) changes.push(putOf(l));
    }
    for (const g of gone) if (!local.has(g) && v.live.has(g)) changes.push(tombOf(g));
    await send(changes, gone);
  }

  async function apply(records: SyncRecord[]) {
    const v = await vault();
    if (!v) return;
    const local = await locals();
    const changes: Change[] = [];
    for (const rec of records) {
      // A local remove not tombstoned yet wins over it.
      if (!validGuid(rec.id) || removed.has(rec.id)) continue;
      // The vault's current copy, not the record: a flush ahead in the chain may have put a newer one since.
      if (rec.del) {
        if (v.dead.has(rec.id) && local.has(rec.id)) await remove(rec.id);
        continue;
      }
      const x = v.live.get(rec.id), l = local.get(rec.id);
      if (!x) continue;
      // Same, or a real local edit waiting for its flush (the engine orders the two then); else the engine's version wins.
      if (l && (same(l, x) || (marked.has(l.guid) && !ours(l)))) continue;
      await adopt(x, v.live, changes);
    }
    await send(changes);
  }

  return {
    /** At start, on each `sync.changed` and when the link changes: both sides merged (the link's merge, and the re-put after a lost seal key). */
    refresh() {
      follow();
      return run(reconcile);
    },
    /** The host's `sync.apply`: other devices' logins written here. */
    arrived(records: SyncRecord[]): Promise<void> {
      follow();
      const logins = records.filter((r) => r.kind === "login");
      return logins.length ? run(() => apply(logins)) : Promise.resolve();
    },
    /** Firefox's `passwordmgr-storage-changed`: the guids go out with the next flush. */
    changed(kind: "add" | "modify" | "remove", guids: string[]) {
      follow();
      for (const g of guids) {
        (kind === "remove" ? marked : removed).delete(g);
        // A remove made while unlinked, or with this device's passwords box unchecked, belongs to no vault: never sent.
        if (kind !== "remove") marked.add(g);
        else if (linked && !locked && o.state().syncSecrets) removed.add(g);
      }
      if (timer) return;
      timer = true;
      setTimer(() => void run(flush), LOGINS_FLUSH_MS);
    },
  };
}
