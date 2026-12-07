// Spaces, folders, pinned tabs and essentials as one sync record each, and back. Pure: the chrome bridge does the I/O.
import { initialState } from "../state/initial-state";
import type { BrowserState, Favorite, Folder, Space } from "../../shared/model";
import { byOrder, orderKeys } from "./order";

export const SPACE_KINDS = ["space", "folder", "pinned", "essential"] as const;
/** The vault's records, keyed `kind/id`. */
export type Vault = Map<string, { del?: true; data?: Record<string, unknown> }>;
export type Change = { kind: string; id: string; del?: true; data?: unknown };

type Rec = { id: string; order: string; data: Record<string, unknown> };

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The live records of a kind, sorted by order key then id. */
function live(vault: Vault, kind: string): Rec[] {
  const out: Rec[] = [];
  for (const [key, r] of vault) {
    if (r.del || !r.data || !key.startsWith(kind + "/")) continue;
    out.push({ id: key.slice(kind.length + 1), order: str(r.data.order), data: r.data });
  }
  return out.sort(byOrder);
}

/** Order keys for a list, keeping the vault's where they still fit. */
function keys(kind: string, ids: string[], vault: Vault): Map<string, string> {
  const known = new Map<string, string>();
  for (const id of ids) {
    const r = vault.get(`${kind}/${id}`);
    if (!r?.del && typeof r?.data?.order === "string") known.set(id, r.data.order);
  }
  return orderKeys(ids, known);
}

export function toRecords(state: BrowserState, vault: Vault): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  const spaces = state.spaces.filter((s) => !s.private);
  const so = keys("space", spaces.map((s) => s.id), vault);
  for (const s of spaces) {
    out.set(`space/${s.id}`, { name: s.name, icon: s.icon, aura: s.aura, profile: s.profile, order: so.get(s.id) });
    const fo = keys("folder", s.folders.map((f) => f.id), vault);
    for (const f of s.folders) out.set(`folder/${f.id}`, { space: s.id, name: f.name, order: fo.get(f.id) });
    const po = keys("pinned", s.pinned.map((p) => p.id), vault);
    for (const p of s.pinned) out.set(`pinned/${p.id}`, { space: s.id, url: p.url, title: p.title, favicon: p.favicon, folder: p.folder ?? null, order: po.get(p.id) });
  }
  const eo = keys("essential", state.essentials.map((e) => e.id), vault);
  for (const e of state.essentials) out.set(`essential/${e.id}`, { url: e.url, title: e.title, favicon: e.favicon, site: e.site ?? null, order: eo.get(e.id) });
  return out;
}

export function diff(current: Map<string, Record<string, unknown>>, vault: Vault): Change[] {
  const changes: Change[] = [];
  for (const [key, data] of current) {
    const v = vault.get(key);
    // Only the current fields count: the engine merges a put over the previous version, so extra vault fields stay anyway.
    const fields = Object.keys(data).sort();
    if (v?.del || !v?.data || JSON.stringify(data, fields) !== JSON.stringify(v.data, fields)) changes.push({ ...split(key), data });
  }
  for (const [key, v] of vault) {
    if (!v.del && !current.has(key) && (SPACE_KINDS as readonly string[]).includes(split(key).kind)) changes.push({ ...split(key), del: true });
  }
  return changes;
}

function split(key: string): { kind: string; id: string } {
  const i = key.indexOf("/");
  return { kind: key.slice(0, i), id: key.slice(i + 1) };
}

export function fromRecords(state: BrowserState, vault: Vault): { spaces: Space[]; essentials: Favorite[] } {
  const privates = new Set(state.spaces.filter((s) => s.private).map((s) => s.id));
  const collapsed = new Map(state.spaces.flatMap((s) => s.folders).map((f) => [f.id, f.collapsed]));
  const folders = live(vault, "folder");
  const pinned = live(vault, "pinned");
  // A space made private here but not yet deleted from the vault stays this device's private space.
  const spaces: Space[] = live(vault, "space").filter((r) => !privates.has(r.id)).map((r) => {
    const own: Folder[] = folders.filter((f) => f.data.space === r.id).map((f) => ({ id: f.id, name: str(f.data.name), collapsed: collapsed.get(f.id) ?? false }));
    const ids = new Set(own.map((f) => f.id));
    return {
      id: r.id, name: str(r.data.name), icon: str(r.data.icon), private: false,
      profile: str(r.data.profile) as Space["profile"], aura: str(r.data.aura) as Space["aura"],
      folders: own,
      pinned: pinned.filter((p) => p.data.space === r.id).map((p) => {
        const folder = strOrNull(p.data.folder);
        const f: Favorite = { id: p.id, url: str(p.data.url), title: str(p.data.title), favicon: strOrNull(p.data.favicon) };
        if (folder !== null && ids.has(folder)) f.folder = folder;
        return f;
      }),
    };
  });
  // No public space left is the caller's to fix: the reducer adds a fresh default space.
  state.spaces.forEach((s, i) => {
    if (s.private) spaces.splice(Math.min(i, spaces.length), 0, s);
  });
  const keepLoaded = new Map(state.essentials.map((e) => [e.id, e.keepLoaded]));
  const essentials = live(vault, "essential").map((r) => {
    const e: Favorite = { id: r.id, url: str(r.data.url), title: str(r.data.title), favicon: strOrNull(r.data.favicon) };
    const site = strOrNull(r.data.site);
    if (site !== null) e.site = site;
    const keep = keepLoaded.get(r.id);
    if (keep !== undefined) e.keepLoaded = keep;
    return e;
  });
  return { spaces, essentials };
}

/** A space as a fresh install creates it: empty, with the default name, icon and aura. */
function asCreated(s: Space): boolean {
  const d = initialState(() => "").spaces[0]!;
  return !s.pinned.length && !s.folders.length && s.name === d.name && s.icon === d.icon && s.aura === d.aura;
}

const publicSpaces = (state: BrowserState) => state.spaces.filter((s) => !s.private);

export function untouched(state: BrowserState): boolean {
  const pub = publicSpaces(state);
  return pub.length === 1 && asCreated(pub[0]!) && !state.essentials.length;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function mergeLocal(state: BrowserState, vault: Vault): { spaces: Space[]; essentials: Favorite[]; remap: Record<string, string> } {
  const { spaces, essentials } = fromRecords(state, vault);
  const remap: Record<string, string> = {};
  const vaultSpaces = spaces.filter((s) => !s.private);

  for (const e of state.essentials) {
    if (essentials.some((x) => x.id === e.id)) continue;
    const same = essentials.find((x) => x.url === e.url);
    if (same) remap[e.id] = same.id;
    else essentials.push({ ...e });
  }

  // A device that rejoins keeps its ids: any id the vault holds, in any space, is the vault's item.
  const taken = new Set(vaultSpaces.flatMap((s) => [s.id, ...s.folders.map((f) => f.id), ...s.pinned.map((p) => p.id)]));
  const pub = publicSpaces(state);
  for (const s of pub) {
    // Dropped for the vault's spaces: its tabs go to the first one (applySyncedSpaces), and so do its chats and history.
    if (pub.length === 1 && asCreated(s) && vaultSpaces.length) {
      remap[s.id] = vaultSpaces[0]!.id;
      continue;
    }
    let into = vaultSpaces.find((x) => x.id === s.id) ?? vaultSpaces.find((x) => sameName(x.name, s.name));
    if (into && into.id !== s.id) remap[s.id] = into.id;
    if (!into) spaces.push((into = { ...s, folders: [], pinned: [] }));
    for (const f of s.folders) {
      if (taken.has(f.id)) continue;
      const same = into.folders.find((x) => sameName(x.name, f.name));
      if (same) remap[f.id] = same.id;
      else into.folders.push({ ...f });
    }
    for (const p of s.pinned) {
      if (taken.has(p.id)) continue;
      const same = into.pinned.find((x) => x.url === p.url);
      if (same) { remap[p.id] = same.id; continue; }
      const { folder, ...rest } = p;
      const target = folder === undefined ? undefined : (remap[folder] ?? folder);
      into.pinned.push(target !== undefined && into.folders.some((x) => x.id === target) ? { ...rest, folder: target } : rest);
    }
  }
  return { spaces, essentials, remap };
}
