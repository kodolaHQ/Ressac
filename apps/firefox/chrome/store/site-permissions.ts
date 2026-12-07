import { AGENT_PROFILE, DEFAULT_PROFILE, type Decision, type WindowId, type TabId, type ProfileId, type Outcome, type Permission } from "../../shared/model";

export type SitePermission = Permission | "screen-share" | "drm" | "midi";

export interface SiteRequest {
  tabId: TabId | null;
  windowId: WindowId | null;
  profile: ProfileId;
  origin: string;
  kind: string;
  mediaTypes?: readonly string[];
  link?: string;
  /** The request is gone (its page navigated or closed): its question falls. */
  signal?: AbortSignal;
}

export interface SitePermissions {
  readonly ready: Promise<void>;
  /** true = granted. Unknown kind: false, no question. */
  handle(r: SiteRequest): Promise<boolean>;
  /** Synchronous, from the remembered decisions. */
  check(profile: ProfileId, origin: string, kind: string, mediaType?: string): boolean;
  /** After `ready`: one entry per profile and origin. */
  list(): Promise<{ profile: ProfileId; origin: string; permissions: Partial<Record<SitePermission, Decision>> }[]>;
  forget(profile: ProfileId, origin: string): Promise<void>;
  removeProfile(profile: ProfileId): Promise<void>;
  /** Synchronous, after `ready`: a copy of the profile's decisions, by "<origin> <permission>". */
  decisions(profile: ProfileId): Record<string, Decision>;
  /** Synchronous, after `ready`: sync's writes, each key set or (null) removed, mirrored into Firefox. No `onChanged`. */
  write(profile: ProfileId, changes: Record<string, Decision | null>): Promise<void>;
  /** A local change: a decision kept, a site forgotten, or (`removed`) the whole profile; told synchronously. */
  onChanged(listener: (profile: ProfileId, removed: boolean) => void): void;
  /** Sync's writes (another device's decisions applied here): pages listing the decisions read again. Unsubscribes. */
  onSynced(listener: () => void): () => void;
  /** After `ready`: the profiles whose file was missing or invalid at start (their decisions here are not what sync last saw). */
  readonly unread: ReadonlySet<ProfileId>;
}

interface Files {
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
}

const NO_REQUEST = new Set(["fullscreen", "clipboard-sanitized-write"]);
const SIMPLE = new Set(["notifications", "geolocation", "drm", "midi", "screen-share"]);
/** Asked every time, never remembered. */
const NOT_KEPT = new Set<SitePermission>(["screen-share", "open-app"]);

/** The kernel's permission names, plus the three new kinds; [] = unknown. */
function translate(kind: string, mediaTypes: readonly string[] = []): SitePermission[] {
  if (kind === "media") {
    const p: SitePermission[] = [];
    if (mediaTypes.includes("video")) p.push("media-camera");
    if (mediaTypes.includes("audio")) p.push("media-micro");
    return p;
  }
  return SIMPLE.has(kind) ? [kind as SitePermission] : [];
}

const key = (origin: string, p: SitePermission) => `${origin} ${p}`;

/** `permissions.json` for the default profile. */
export const fileOf = (dir: string, id: ProfileId) => `${dir}/${id === DEFAULT_PROFILE ? "permissions.json" : `permissions-${id}.json`}`;

/** A flat record of "allow" | "deny". */
export function parse(text: string): Record<string, Decision> | null {
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((d) => d === "allow" || d === "deny")) return v as Record<string, Decision>;
  } catch {
    // Unreadable JSON: treated as invalid below.
  }
  return null;
}

const defaultFiles: Files = {
  read: async (path) => {
    try {
      return await IOUtils.readUTF8(path);
    } catch {
      return null;
    }
  },
  write: async (path, text) => {
    await IOUtils.makeDirectory(PathUtils.parent(path)!, { createAncestors: true, ignoreExisting: true });
    const tmp = `${path}.tmp`;
    await IOUtils.writeUTF8(tmp, text);
    await IOUtils.move(tmp, path);
  },
  remove: (path) => IOUtils.remove(path, { ignoreAbsent: true }),
};

/** Site permissions: asked once per (profile, origin, permission), kept in the profile's permissions file and mirrored into Firefox. */
export function createSitePermissions(o: {
  dataDir: string;
  profiles: () => ProfileId[];
  ask: (d: { tabId: TabId | null; windowId: WindowId | null; origin: string; permissions: SitePermission[]; link?: string }, signal?: AbortSignal) => Promise<Outcome>;
  firefox: { set(profile: ProfileId, origin: string, p: SitePermission, d: Decision): void; remove(profile: ProfileId | null, origin: string | null): void };
  files?: Files;
}): SitePermissions {
  const files = o.files ?? defaultFiles;
  const memo = new Map<ProfileId, Record<string, Decision>>();
  const pending = new Map<string, Promise<Outcome>>();
  let writes: Promise<void> = Promise.resolve();
  // A mirror failure (e.g. a hand-edited origin Firefox cannot parse) skips that entry, never the whole store.
  const mirror = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      console.warn("[site-permissions] not mirrored into Firefox:", e);
    }
  };
  const listeners: ((profile: ProfileId, removed: boolean) => void)[] = [];
  const changed = (profile: ProfileId, removed = false) => listeners.forEach((l) => l(profile, removed));
  const synced = new Set<() => void>();
  const unread = new Set<ProfileId>();
  const of = (profile: ProfileId) => memo.get(profile) ?? memo.set(profile, {}).get(profile)!;

  // Writes are chained so two decisions never race on the temporary file.
  const save = (profile: ProfileId) => {
    const text = JSON.stringify(of(profile), null, 2);
    writes = writes.then(() => files.write(fileOf(o.dataDir, profile), text)).catch((e) => console.error("[site-permissions] write failed:", e));
    return writes;
  };

  const ready = (async () => {
    // Firefox starts empty: it is rebuilt from the files, so nothing it kept on its own outlives them.
    mirror(() => o.firefox.remove(null, null));
    // The agent's tabs have their own profile, never among the profiles in use.
    for (const profile of new Set([DEFAULT_PROFILE, AGENT_PROFILE, ...o.profiles()])) {
      const path = fileOf(o.dataDir, profile);
      const text = await files.read(path);
      const decisions = text === null ? null : parse(text);
      if (!decisions) unread.add(profile);
      if (text === null) continue;
      if (!decisions) {
        console.warn(`[site-permissions] ${path} invalid: no decision loaded`);
        continue;
      }
      memo.set(profile, decisions);
      for (const [k, d] of Object.entries(decisions)) {
        const i = k.lastIndexOf(" ");
        mirror(() => o.firefox.set(profile, k.slice(0, i), k.slice(i + 1) as SitePermission, d));
      }
    }
  })();

  return {
    ready,
    unread,
    async handle(r) {
      await ready;
      if (NO_REQUEST.has(r.kind)) return true;
      const { tabId, windowId, origin, signal } = r;
      // Handing a link to another application: asked every time, with the link in view.
      if (r.kind === "openExternal") {
        if (!r.link) return false;
        return (await o.ask({ tabId: tabId, windowId: windowId, origin: origin, permissions: ["open-app"], link: r.link }, signal)) === "allow";
      }
      const permissions = translate(r.kind, r.mediaTypes);
      if (permissions.length === 0) return false;
      if (permissions.every((p) => NOT_KEPT.has(p))) return (await o.ask({ tabId: tabId, windowId: windowId, origin: origin, permissions }, signal)) === "allow";
      const decisions = of(r.profile);
      const k = (p: SitePermission) => `${r.profile}\n${key(origin, p)}`;
      const unknown = permissions.filter((p) => !decisions[key(origin, p)]);
      // One question pending per (profile, origin, permission): another banner already asks it.
      const fresh = unknown.filter((p) => !pending.has(k(p)));
      if (fresh.length) {
        const answer = o.ask({ tabId: tabId, windowId: windowId, origin: origin, permissions: fresh }, signal);
        for (const p of fresh) pending.set(k(p), answer);
        const done = () => fresh.forEach((p) => pending.delete(k(p)));
        void answer.then((d) => {
          done();
          // Withdrawn without an answer (tab closed): refused this time, asked again next time.
          if (d === "withdrawn") return;
          for (const p of fresh) decisions[key(origin, p)] = d;
          // The profile was removed while the question was open: the answer holds for this request only.
          if (memo.get(r.profile) !== decisions) return;
          for (const p of fresh) mirror(() => o.firefox.set(r.profile, origin, p, d));
          void save(r.profile);
          changed(r.profile);
        }, done);
      }
      await Promise.all(unknown.map((p) => pending.get(k(p))));
      return permissions.every((p) => decisions[key(origin, p)] === "allow");
    },
    check(profile, origin, kind, mediaType) {
      if (NO_REQUEST.has(kind)) return true;
      const permissions = translate(kind, mediaType ? [mediaType] : []);
      return permissions.length > 0 && permissions.every((p) => memo.get(profile)?.[key(origin, p)] === "allow");
    },
    async list() {
      await ready;
      return [...memo].flatMap(([profile, decisions]) => {
        const byOrigin = new Map<string, Partial<Record<SitePermission, Decision>>>();
        for (const [k, d] of Object.entries(decisions)) {
          const i = k.lastIndexOf(" ");
          const origin = k.slice(0, i);
          byOrigin.set(origin, { ...byOrigin.get(origin), [k.slice(i + 1)]: d });
        }
        return [...byOrigin].map(([origin, permissions]) => ({ profile, origin, permissions }));
      });
    },
    async forget(profile, origin) {
      await ready;
      const decisions = of(profile);
      for (const k of Object.keys(decisions)) if (k.startsWith(`${origin} `)) delete decisions[k];
      mirror(() => o.firefox.remove(profile, origin));
      changed(profile);
      await save(profile);
    },
    async removeProfile(profile) {
      // Synchronously, before the caller removes the container: Firefox's entries are found through it.
      memo.delete(profile);
      mirror(() => o.firefox.remove(profile, null));
      changed(profile, true);
      await ready;
      await (writes = writes.then(() => files.remove(fileOf(o.dataDir, profile))).catch((e) => console.error("[site-permissions] remove failed:", e)));
    },
    decisions: (profile) => ({ ...memo.get(profile) }),
    write(profile, changes) {
      const decisions = of(profile);
      const touched = new Set<string>();
      for (const [k, d] of Object.entries(changes)) {
        const i = k.lastIndexOf(" ");
        if (d) {
          decisions[k] = d;
          mirror(() => o.firefox.set(profile, k.slice(0, i), k.slice(i + 1) as SitePermission, d));
        } else if (k in decisions) {
          delete decisions[k];
          touched.add(k.slice(0, i));
        }
      }
      // Firefox removes per origin: the origin's other decisions go back in.
      for (const origin of touched) {
        mirror(() => o.firefox.remove(profile, origin));
        for (const [k, d] of Object.entries(decisions)) if (k.startsWith(`${origin} `)) mirror(() => o.firefox.set(profile, origin, k.slice(origin.length + 1) as SitePermission, d));
      }
      const saved = save(profile);
      for (const l of synced)
        try {
          l();
        } catch {
          // A page gone without unsubscribing (dead object): forgotten.
          synced.delete(l);
        }
      return saved;
    },
    onChanged: (listener) => void listeners.push(listener),
    onSynced(listener) {
      synced.add(listener);
      return () => void synced.delete(listener);
    },
  };
}
