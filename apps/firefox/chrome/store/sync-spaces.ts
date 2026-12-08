import type { Action } from "../../shared/api";
import { AURA_IDS, DEFAULT_AURA } from "../../shared/aura";
import { AGENT_PROFILE, DEFAULT_PROFILE, FAVICON_MAX, hasView, type BrowserState, type Favorite, type Space } from "../../shared/model";
import type { SyncRecord } from "../../shared/sync";
import { initialState } from "../../core/state/initial-state";
import { SPACE_KINDS, diff, fromRecords, mergeLocal, toRecords, untouched, type Change, type Vault } from "../../core/sync/spaces";

type Entry = { del?: true; data?: Record<string, unknown> };
type Synced = { spaces: Space[]; essentials: Favorite[] };

const keyOf = (r: { kind: string; id: string }) => `${r.kind}/${r.id}`;
const entryOf = (r: { del?: true; data?: unknown }): Entry =>
  r.del ? { del: true } : { data: r.data && typeof r.data === "object" && !Array.isArray(r.data) ? (r.data as Record<string, unknown>) : {} };
const isSpaceKind = (kind: string) => (SPACE_KINDS as readonly string[]).includes(kind);
const splitKey = (key: string) => ({ kind: key.slice(0, key.indexOf("/")), id: key.slice(key.indexOf("/") + 1) });
// Records and items are plain JSON.
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const favorite = (f: Favorite): Favorite => {
  const out = { ...f, favicon: f.favicon && f.favicon.length > FAVICON_MAX ? null : f.favicon };
  if (out.site !== undefined && !/^[a-z0-9-]{1,100}$/.test(out.site)) delete out.site;
  return out;
};
// Anything else (javascript:, file:, about:…) would load with the system principal (chrome/window/tabs.ts); ressac: pages are drawn by the UI.
const loadable = (f: Favorite) => typeof f.url === "string" && (/^https?:\/\//i.test(f.url) || !hasView(f.url));
/** Another device's data, held to the session loader's rules (core/state/persistence.ts): one bad field never blocks the rest. */
function clean(s: Synced): Synced {
  return {
    spaces: s.spaces.filter((x) => x.id).map((x) => x.private ? x : {
      ...x,
      aura: (AURA_IDS as readonly string[]).includes(x.aura) ? x.aura : DEFAULT_AURA,
      // Never the agent's or a site app's cookies for a space.
      profile: x.profile && x.profile !== AGENT_PROFILE && !x.profile.startsWith("site-") ? x.profile : DEFAULT_PROFILE,
      folders: x.folders.filter((f) => f.id),
      pinned: x.pinned.filter((p) => p.id && loadable(p)).map(favorite),
    }),
    essentials: s.essentials.filter((e) => e.id && loadable(e)).map(favorite),
  };
}

/**
 * Carries spaces, folders, pinned tabs and essentials between the store and the host's vault, once this device is linked
 * to the vault (`syncLinked`): an empty vault takes this device's items, a fresh install takes the vault's, any other
 * device asks the user to merge or replace first. Requests may fail (host restarting, sync off): nothing here throws.
 */
export function createSpacesSync(o: { request(method: string, params?: unknown): Promise<unknown>; dispatch(a: Action): void; state(): BrowserState }) {
  let vaultId: string | null = null;
  /** What the vault holds, as far as this device knows: its records, arrivals, and this device's puts as soon as sent. */
  let vault: Vault = new Map();
  /** What changed the map since the latest refresh asked (undefined: removed), laid over its answer. */
  let recent = new Map<string, Entry | undefined>();
  /**
   * Local changes not in the vault yet: spaces and essentials as they were before the first of them (`at` orders bases,
   * the oldest covers the most). Sent before anything from the vault is installed, which would undo them otherwise.
   */
  let base: { view: Synced; at: number } | null = null;
  let tick = 0;
  /** Counts refreshes: an answer overtaken by a newer one is dropped. */
  let asked = 0;

  const set = (key: string, e: Entry | undefined) => {
    if (e) vault.set(key, e);
    else vault.delete(key);
    recent.set(key, e);
  };
  const linked = (state: BrowserState) => vaultId !== null && state.syncLinked === vaultId;
  const link = () => {
    base = null;
    o.dispatch({ type: "setSyncLinked", vaultId });
    o.dispatch({ type: "setSyncSpacesChoice", choice: null });
  };

  /** Sends `changes`; on failure the map forgets them and `from` becomes the base again, so the next flush resends them. */
  const put = (changes: Change[], from: { view: Synced; at: number }) => {
    // A pinned tab or folder whose space has not arrived yet is only missing here, not deleted.
    changes = changes.filter((c) => !c.del || c.kind === "space" || c.kind === "essential" || vault.has(`space/${vault.get(keyOf(c))?.data?.space}`));
    if (!changes.length) return;
    const sent = changes.map((c) => {
      const key = keyOf(c), before = vault.get(key);
      // The engine merges a put's fields over the record it has.
      const e: Entry = c.del ? { del: true } : { data: { ...(before?.del ? {} : before?.data), ...(c.data as Record<string, unknown>) } };
      set(key, e);
      return { key, before, e };
    });
    void o.request("sync.put", { changes }).catch(() => {
      // Unless something newer took its place meanwhile.
      for (const s of sent) if (vault.get(s.key) === s.e) set(s.key, s.before);
      if (!base || from.at < base.at) base = from;
    });
  };
  /** Nothing of this device's own yet in the vault: everything it has is its change. */
  const none = () => ({ view: { spaces: [], essentials: [] }, at: -1 });

  /**
   * This device's changes since `base`, field by field: what changed here and differs from the vault, deletions of what
   * was here and was removed here. Never what only the vault changed, nor a field the sanitizer rewrote.
   */
  const flush = () => {
    const state = o.state();
    if (!base || !linked(state)) return;
    const from = base;
    base = null;
    const was = toRecords({ ...state, ...from.view }, vault), now = toRecords(state, vault);
    const changes: Change[] = [];
    for (const [key, data] of now) {
      const old = was.get(key), v = vault.get(key);
      const fields = Object.keys(data).filter((f) => !old || !same(old[f], data[f]));
      if (!fields.length) continue;
      // Absent or deleted in the vault: the whole item, a partial one would be all it holds.
      if (!v?.data || v.del) changes.push({ ...splitKey(key), data });
      else {
        const out = fields.filter((f) => !same(v.data![f], data[f]));
        if (out.length) changes.push({ ...splitKey(key), data: Object.fromEntries(out.map((f) => [f, data[f]])) });
      }
    }
    for (const key of was.keys()) if (!now.has(key) && vault.get(key)?.data && !vault.get(key)!.del) changes.push({ ...splitKey(key), del: true });
    put(changes, from);
  };

  const install = (s: Synced, remap?: Record<string, string>) => {
    const { spaces, essentials } = clean(s);
    const state = o.state();
    if (!remap && same(spaces, state.spaces) && same(essentials, state.essentials)) return;
    o.dispatch({ type: "applySyncedSpaces", spaces, essentials, ...(remap && { remap }) });
  };
  /**
   * The vault's spaces in place of this device's public ones: each dropped one moves to the first public space, as its
   * tabs do (applySyncedSpaces), so its chats and history follow.
   */
  const replaceWith = (s: Synced) => {
    // No public space in the vault: the one applySyncedSpaces would add is made here, so its id is the target.
    if (!clean(s).spaces.some((x) => !x.private)) s = { ...s, spaces: [...s.spaces, initialState(() => crypto.randomUUID()).spaces[0]!] };
    const first = clean(s).spaces.find((x) => !x.private)?.id;
    const dropped = o.state().spaces.filter((x) => !x.private && !s.spaces.some((y) => y.id === x.id));
    install(s, first && dropped.length ? Object.fromEntries(dropped.map((x) => [x.id, first])) : undefined);
  };
  /** The vault into the store, this device's unsent changes first (they are in the map from then on). */
  const follow = () => {
    flush();
    install(fromRecords(o.state(), vault));
  };

  return {
    /** At start and on each `sync.changed`: reads the vault, then follows it, links to it, or asks. */
    async refresh() {
      const n = ++asked;
      recent = new Map();
      const r = (await o.request("sync.records", { kinds: SPACE_KINDS }).catch(() => "unready")) as { vaultId: string; records: SyncRecord[] } | null | "unready";
      // Not readable now (host restarting, folder away, not read yet): nothing is known, nothing changes.
      if (r === "unready" || n !== asked) return;
      if (!r) {
        // Sync turned off: the next vault links again.
        vaultId = null;
        vault = new Map();
        base = null;
        if (o.state().syncLinked !== null) o.dispatch({ type: "setSyncLinked", vaultId: null });
        // Sync started again later starts with passwords unchecked, as on a new device.
        if (o.state().syncSecrets) o.dispatch({ type: "setSyncSecrets", on: false });
        o.dispatch({ type: "setSyncSpacesChoice", choice: null });
        return;
      }
      vaultId = r.vaultId;
      vault = new Map(r.records.filter((x) => isSpaceKind(x.kind)).map((x) => [keyOf(x), entryOf(x)]));
      for (const [key, e] of recent) {
        if (e) vault.set(key, e);
        else vault.delete(key);
      }
      const state = o.state();
      // The vault is the truth: never a whole diff from here, it would delete what this device missed.
      if (linked(state)) follow();
      else if (![...vault.values()].some((e) => !e.del)) {
        link();
        put(diff(toRecords(o.state(), vault), vault), none());
      } else if (untouched(state)) {
        replaceWith(fromRecords(state, vault));
        link();
      } else o.dispatch({ type: "setSyncSpacesChoice", choice: { spaces: state.spaces.filter((s) => !s.private).length, essentials: state.essentials.length } });
    },
    /** A store listener: a local change to spaces or essentials goes to the vault, once linked (kept until the vault is read). */
    changed(state: BrowserState, previous: BrowserState, action?: Action) {
      if (action?.type === "applySyncedSpaces" || (state.spaces === previous.spaces && state.essentials === previous.essentials) || state.syncLinked === null) return;
      base ??= { view: { spaces: previous.spaces, essentials: previous.essentials }, at: ++tick };
      flush();
    },
    /** The host's `sync.apply`: followed once linked, held until the link otherwise. */
    arrived(records: SyncRecord[]) {
      const mine = records.filter((r) => isSpaceKind(r.kind));
      if (!mine.length) return;
      for (const r of mine) set(keyOf(r), entryOf(r));
      if (linked(o.state())) follow();
    },
    /** The user's answer to « Fusionner » or « Remplacer ». */
    async choose(c: "merge" | "replace") {
      if (c !== "merge" && c !== "replace") throw new Error("chooseSpaces: merge or replace");
      const state = o.state();
      if (vaultId === null || linked(state)) return void o.dispatch({ type: "setSyncSpacesChoice", choice: null });
      if (c === "merge") {
        const m = mergeLocal(state, vault);
        install(m, Object.keys(m.remap).length ? m.remap : undefined);
        link();
        // Only what the merge added over the vault as installed: never what the sanitizer dropped or rewrote, and on a
        // failed put never over a later edit from elsewhere.
        base = { view: clean(fromRecords(state, vault)), at: -1 };
        flush();
      } else {
        // The vault alone, with this device's private spaces: its public spaces (their tabs, chats and history moved) and essentials are gone.
        replaceWith(fromRecords(state, vault));
        link();
      }
    },
  };
}
