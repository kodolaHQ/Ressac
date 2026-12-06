import type { Action } from "../../shared/api";
import { AURA_IDS, DEFAULT_AURA } from "../../shared/aura";
import { AGENT_PROFILE, DEFAULT_PROFILE, FAVICON_MAX, type BrowserState, type Favorite, type Space } from "../../shared/model";
import type { SyncRecord } from "../../shared/sync";
import { SPACE_KINDS, diff, fromRecords, mergeLocal, toRecords, untouched, type Change, type Vault } from "../../core/sync/spaces";

type Entry = { del?: true; data?: Record<string, unknown> };
type Synced = { spaces: Space[]; essentials: Favorite[] };

const keyOf = (r: { kind: string; id: string }) => `${r.kind}/${r.id}`;
const entryOf = (r: { del?: true; data?: unknown }): Entry =>
  r.del ? { del: true } : { data: r.data && typeof r.data === "object" && !Array.isArray(r.data) ? (r.data as Record<string, unknown>) : {} };
const isSpaceKind = (kind: string) => (SPACE_KINDS as readonly string[]).includes(kind);

const favorite = (f: Favorite): Favorite => {
  const out = { ...f, favicon: f.favicon && f.favicon.length > FAVICON_MAX ? null : f.favicon };
  if (out.site !== undefined && !/^[a-z0-9-]{1,100}$/.test(out.site)) delete out.site;
  return out;
};
/** Another device's data, held to the session loader's rules (core/state/persistence.ts): one bad field never blocks the rest. */
function clean(s: Synced): Synced {
  return {
    spaces: s.spaces.filter((x) => x.id).map((x) => x.private ? x : {
      ...x,
      aura: (AURA_IDS as readonly string[]).includes(x.aura) ? x.aura : DEFAULT_AURA,
      // Never the agent's cookies for a space.
      profile: x.profile && x.profile !== AGENT_PROFILE ? x.profile : DEFAULT_PROFILE,
      folders: x.folders.filter((f) => f.id),
      pinned: x.pinned.filter((p) => p.id).map(favorite),
    }),
    essentials: s.essentials.filter((e) => e.id).map(favorite),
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
  /** Keys whose put failed: sent again at the next linked refresh, which would otherwise undo them here. */
  let failed = new Set<string>();
  /** Counts refreshes: an answer overtaken by a newer one is dropped. */
  let asked = 0;

  const set = (key: string, e: Entry | undefined) => {
    if (e) vault.set(key, e);
    else vault.delete(key);
    recent.set(key, e);
  };
  const linked = (state: BrowserState) => vaultId !== null && state.syncLinked === vaultId;
  const link = () => {
    o.dispatch({ type: "setSyncLinked", vaultId });
    o.dispatch({ type: "setSyncSpacesChoice", choice: null });
  };

  const put = (changes: Change[]) => {
    // A pinned tab or folder whose space has not arrived yet is only missing here, not deleted.
    changes = changes.filter((c) => !c.del || c.kind === "space" || c.kind === "essential" || vault.has(`space/${vault.get(keyOf(c))?.data?.space}`));
    if (!changes.length) return;
    const sent = changes.map((c) => {
      const key = keyOf(c), before = vault.get(key), e = entryOf(c);
      set(key, e);
      return { key, before, e };
    });
    void o.request("sync.put", { changes }).catch(() => {
      for (const s of sent) {
        failed.add(s.key);
        // Unless something newer took its place meanwhile.
        if (vault.get(s.key) === s.e) set(s.key, s.before);
      }
    });
  };

  const install = (s: Synced, remap?: Record<string, string>) => {
    const { spaces, essentials } = clean(s);
    const state = o.state();
    if (!remap && JSON.stringify(spaces) === JSON.stringify(state.spaces) && JSON.stringify(essentials) === JSON.stringify(state.essentials)) return;
    o.dispatch({ type: "applySyncedSpaces", spaces, essentials, ...(remap && { remap }) });
  };

  return {
    /** At start and on each `sync.changed`: reads the vault, then follows it, links to it, or asks. */
    async refresh() {
      const n = ++asked;
      recent = new Map();
      const r = (await o.request("sync.records", { kinds: SPACE_KINDS }).catch(() => undefined)) as { vaultId: string; records: SyncRecord[] } | null | undefined;
      // A failed read says nothing: the host may be restarting.
      if (r === undefined || n !== asked) return;
      if (!r) {
        // Sync off: the next vault links again.
        vaultId = null;
        vault = new Map();
        failed = new Set();
        if (o.state().syncLinked !== null) o.dispatch({ type: "setSyncLinked", vaultId: null });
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
      if (linked(state)) {
        if (failed.size) {
          const retry = failed;
          failed = new Set();
          put(diff(toRecords(state, vault), vault).filter((c) => retry.has(keyOf(c))));
        }
        // The vault is the truth: never a diff from here, it would delete what this device missed.
        install(fromRecords(o.state(), vault));
      } else if (![...vault.values()].some((e) => !e.del)) {
        link();
        put(diff(toRecords(o.state(), vault), vault));
      } else if (untouched(state)) {
        install(fromRecords(state, vault));
        link();
      } else o.dispatch({ type: "setSyncSpacesChoice", choice: { spaces: state.spaces.filter((s) => !s.private).length, essentials: state.essentials.length } });
    },
    /** A store listener: a local change to spaces or essentials goes to the vault, once linked. */
    changed(state: BrowserState, previous: BrowserState, action?: Action) {
      if (action?.type === "applySyncedSpaces" || (state.spaces === previous.spaces && state.essentials === previous.essentials) || !linked(state)) return;
      put(diff(toRecords(state, vault), vault));
    },
    /** The host's `sync.apply`: followed once linked, held until the link otherwise. */
    arrived(records: SyncRecord[]) {
      const mine = records.filter((r) => isSpaceKind(r.kind));
      if (!mine.length) return;
      for (const r of mine) set(keyOf(r), entryOf(r));
      if (linked(o.state())) install(fromRecords(o.state(), vault));
    },
    /** The user's answer to « Fusionner » or « Remplacer ». */
    async choose(c: "merge" | "replace") {
      const state = o.state();
      if (vaultId === null || linked(state)) return void o.dispatch({ type: "setSyncSpacesChoice", choice: null });
      if (c === "merge") {
        const m = mergeLocal(state, vault);
        install(m, Object.keys(m.remap).length ? m.remap : undefined);
        link();
        put(diff(toRecords(o.state(), vault), vault));
      } else {
        // The vault alone, with this device's private spaces: its public spaces and essentials are gone.
        install(fromRecords(state, vault));
        link();
      }
    },
  };
}
