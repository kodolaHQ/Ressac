import { beforeEach, expect, it } from "vitest";
import { createPermissionsSync, parsePermissionRecordId, permissionRecordId, validPermissionRecord } from "../../chrome/store/sync-permissions";
import { createSitePermissions } from "../../chrome/store/site-permissions";
import { initialState } from "../../core/state/initial-state";
import type { BrowserState, Decision, Outcome, Space } from "../../shared/model";
import type { SyncRecord } from "../../shared/sync";

type Change = { kind: string; id: string; del?: true; data?: unknown };
const K = "site-permission";
const A = "https://a.example";
const B = "https://b.example";
const v = { c: 1, d: "other" };
const rec = (id: string, value: Decision): SyncRecord => ({ kind: K, id, v, data: { value } });
const tomb = (id: string): SyncRecord => ({ kind: K, id, v, del: true });

let state: BrowserState;
let host: { vaultId?: string; answer: "on" | "unready" | null; vault: SyncRecord[]; puts: Change[]; failPut?: boolean; refuse?: boolean };
let timers: (() => void)[];

/** One device: Ressac's real permission module over an in-memory disk and Firefox, and its bridge. */
function device(files: Record<string, Record<string, Decision> | string> = {}, o: { containers?: string[]; looks?: { text: string | null } } = {}) {
  const disk = new Map(Object.entries(files).map(([p, d]) => [`/d/${p === "default" ? "permissions.json" : `permissions-${p}.json`}`, typeof d === "string" ? d : JSON.stringify(d)]));
  const firefox: string[] = [];
  let answer: Outcome = "allow";
  const containers = new Set(["default", ...(o.containers ?? ["p2", "p3"])]);
  const perms = createSitePermissions({
    dataDir: "/d",
    profiles: () => Object.keys(files),
    ask: async () => answer,
    firefox: { set: (p, origin, perm, d) => void firefox.push(`set ${p} ${origin} ${perm} ${d}`), remove: (p, origin) => void firefox.push(`remove ${p} ${origin}`) },
    files: { read: async (p) => disk.get(p) ?? null, write: async (p, t) => void disk.set(p, t), remove: async (p) => void disk.delete(p) },
  });
  const request = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === "sync.records") return host.answer === "on" ? { vaultId: host.vaultId ?? "V", self: "me", records: structuredClone(host.vault) } : host.answer;
    if (method === "sync.put") {
      if (host.failPut) throw new Error("down");
      if (host.refuse) return { ok: false, error: "invalid" };
      const changes = (params as { changes: Change[] }).changes;
      host.puts.push(...changes);
      for (const c of changes) host.vault = [...host.vault.filter((r) => r.id !== c.id), { kind: c.kind, id: c.id, v, ...(c.del ? { del: true as const } : { data: c.data }) }];
      return null;
    }
    throw new Error(method);
  };
  const sync = createPermissionsSync({
    request,
    perms,
    hasContainer: (p) => containers.has(p),
    ...(o.looks ? { looks: { read: async () => o.looks!.text, write: async (t: string) => void (o.looks!.text = t) } } : {}),
    state: () => state,
    setTimer: ((f: () => void) => (timers.push(f), 0)) as unknown as typeof setTimeout,
  });
  return {
    perms,
    sync,
    firefox,
    containers,
    here: (p = "default") => perms.decisions(p),
    saved: (p = "default") => JSON.parse(disk.get(`/d/${p === "default" ? "permissions.json" : `permissions-${p}.json`}`) ?? "{}"),
    decide: async (origin: string, kind: string, d: Outcome, profile = "default") => {
      answer = d;
      await perms.handle({ tabId: "t", windowId: "w", profile, origin, kind });
    },
  };
}

const id = (origin: string, perm: string, profile = "default") => permissionRecordId(profile, `${origin} ${perm}`);
const vaultValue = (rid: string) => (host.vault.find((r) => r.id === rid && !r.del)?.data as { value?: string } | undefined)?.value;
const puts = () => host.puts.filter((c) => !c.del).map((c) => c.id);
const tombs = () => host.puts.filter((c) => c.del).map((c) => c.id);
const space = (sid: string, profile: string, priv: boolean): Space => ({ ...state.spaces[0]!, id: sid, name: sid, profile, private: priv });
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  state = { ...initialState(() => "x"), syncLinked: "V" };
  host = { answer: "on", vault: [], puts: [] };
  timers = [];
});

it("gate shut (not linked, a merge choice pending, the engine silent): nothing goes out nor in", async () => {
  const d = device({ default: { [`${A} geolocation`]: "allow" } });
  host.vault = [rec(id(B, "midi"), "allow")];
  for (const shut of [() => (state = { ...state, syncLinked: null }), () => (state = { ...state, syncSpacesChoice: { vaultId: "V" } as never }), () => (host.answer = null)]) {
    shut();
    await d.sync.refresh();
    await d.sync.arrived(host.vault);
    await d.decide(A, "notifications", "deny");
    await settle();
  }
  expect(host.puts).toEqual([]);
  expect(d.here()).not.toHaveProperty(`${B} midi`);
});

it("link: allow against deny ends deny on both devices, whichever links first", async () => {
  for (const order of [0, 1]) {
    host = { answer: "on", vault: [], puts: [] };
    const allow = device({ default: { [`${A} notifications`]: "allow", [`${B} geolocation`]: "deny" } });
    const deny = device({ default: { [`${A} notifications`]: "deny", [`${B} geolocation`]: "allow" } });
    const [first, second] = order ? [deny, allow] : [allow, deny];
    await first.sync.refresh();
    await second.sync.refresh();
    // The first device hears the second's puts.
    await first.sync.arrived(host.vault);
    for (const dev of [allow, deny]) expect(dev.here()).toEqual({ [`${A} notifications`]: "deny", [`${B} geolocation`]: "deny" });
    expect(vaultValue(id(A, "notifications"))).toBe("deny");
    expect(vaultValue(id(B, "geolocation"))).toBe("deny");
    // Firefox's manager follows the module: the allow turned deny is mirrored.
    expect(allow.firefox).toContain(`set default ${A} notifications deny`);
  }
});

it("link: each side's own decisions go to the other; the same decision is one record", async () => {
  const d = device({ default: { [`${A} notifications`]: "allow", [`${A} media-camera`]: "allow" } });
  host.vault = [rec(id(A, "media-camera"), "allow"), rec(id(B, "media-micro"), "allow")];
  await d.sync.refresh();
  expect(d.here()).toEqual({ [`${A} notifications`]: "allow", [`${A} media-camera`]: "allow", [`${B} media-micro`]: "allow" });
  expect(d.saved()).toEqual(d.here());
  expect(d.firefox).toContain(`set default ${B} media-micro allow`);
  expect(puts()).toEqual([id(A, "notifications")]);
});

it("steady state: a decision made here goes; one arriving overrides the old one here; no echo", async () => {
  const d = device();
  await d.sync.refresh();
  await d.decide(A, "geolocation", "allow");
  await settle();
  expect(puts()).toEqual([id(A, "geolocation")]);
  // The other device changed its mind (a later version): the engine's version decides, even an allow over a deny.
  host.vault = [rec(id(A, "geolocation"), "deny"), rec(id(B, "drm"), "allow")];
  await d.sync.arrived(host.vault);
  expect(d.here()).toEqual({ [`${A} geolocation`]: "deny", [`${B} drm`]: "allow" });
  expect(d.firefox).toContain(`set default ${A} geolocation deny`);
  await d.sync.refresh();
  await settle();
  expect(host.puts).toHaveLength(1);
});

it("« Oublier » tombstones the site's decisions; a tombstone arriving removes the decision here and from Firefox", async () => {
  const d = device({ default: { [`${A} notifications`]: "allow", [`${A} midi`]: "deny", [`${B} drm`]: "allow" } });
  await d.sync.refresh();
  await d.perms.forget("default", A);
  await settle();
  expect(tombs().sort()).toEqual([id(A, "midi"), id(A, "notifications")]);
  host.vault = host.vault.map((r) => (r.id === id(B, "drm") ? tomb(r.id) : r));
  await d.sync.arrived([tomb(id(B, "drm"))]);
  expect(d.here()).toEqual({});
  expect(d.firefox).toContain(`remove default ${B}`);
});

it("absence is never a deletion: a decision the vault lacks is put back, never removed here", async () => {
  const d = device({ default: { [`${A} notifications`]: "allow" } });
  await d.sync.refresh();
  host.vault = [];
  host.puts = [];
  await d.sync.refresh();
  expect(d.here()).toEqual({ [`${A} notifications`]: "allow" });
  expect(puts()).toEqual([id(A, "notifications")]);
});

it("an « Oublier » while the gate is shut is tombstoned when it opens; under a new link it is not sent", async () => {
  const d = device({ default: { [`${A} notifications`]: "allow", [`${B} midi`]: "allow" } });
  await d.sync.refresh();
  host.answer = null;
  await d.perms.forget("default", A);
  await settle();
  host.answer = "on";
  await d.sync.refresh();
  expect(tombs()).toEqual([id(A, "notifications")]);
  expect(d.here()).not.toHaveProperty(`${A} notifications`);
  // A new link: the old look is gone, so « Oublier » of B made before it is no deletion there.
  host.answer = null;
  await d.perms.forget("default", B);
  await settle();
  state = { ...state, syncLinked: "W" };
  host = { vaultId: "W", answer: "on", vault: [rec(id(B, "midi"), "allow")], puts: [] };
  await d.sync.refresh();
  expect(tombs()).toEqual([]);
  expect(d.here()).toEqual({ [`${B} midi`]: "allow" });
});

it("a failed put (thrown or refused) is sent by the next pass", async () => {
  const d = device();
  await d.sync.refresh();
  for (const fail of [() => (host.failPut = true), () => (host.refuse = true)]) {
    fail();
    await d.decide(A, "midi", "allow");
    await settle();
    host.failPut = host.refuse = false;
    await d.sync.refresh();
    expect(vaultValue(id(A, "midi"))).toBe("allow");
    await d.perms.forget("default", A);
    await settle();
  }
});

it("site-app and private-only profiles never go out nor come in; screen-share and open-app never sync", async () => {
  state = { ...state, spaces: [...state.spaces, space("s2", "p2", true)] };
  const d = device({ default: { [`${A} screen-share`]: "allow" }, p2: { [`${A} notifications`]: "allow" }, "site-x": { [`${A} notifications`]: "allow" } }, { containers: ["p2", "site-x"] });
  host.vault = [rec("p2|https://b.example|midi", "allow"), rec("site-x|https://b.example|midi", "allow"), { kind: K, id: `default|${B}|open-app`, v, data: { value: "allow" } }];
  await d.sync.refresh();
  await d.sync.arrived(host.vault);
  await d.decide(B, "notifications", "allow", "p2");
  await d.decide(B, "notifications", "allow", "site-x");
  await settle();
  expect(host.puts).toEqual([]);
  expect(d.here("p2")).toEqual({ [`${A} notifications`]: "allow", [`${B} notifications`]: "allow" });
  expect(d.here("site-x")).toEqual({ [`${A} notifications`]: "allow", [`${B} notifications`]: "allow" });
  expect(d.here()).toEqual({ [`${A} screen-share`]: "allow" });
  // A public space on p2: it syncs.
  state = { ...state, spaces: [...state.spaces, space("s3", "p2", false)] };
  await d.sync.refresh();
  expect(d.here("p2")).toHaveProperty(`${B} midi`, "allow");
  expect(puts().sort()).toEqual([id(A, "notifications", "p2"), id(B, "notifications", "p2")]);
});

it("a public space's profile whose container does not exist here waits; once it does, its decisions arrive", async () => {
  state = { ...state, spaces: [...state.spaces, space("s2", "p4", false)] };
  const d = device({}, { containers: [] });
  host.vault = [rec(id(A, "geolocation", "p4"), "allow")];
  await d.sync.refresh();
  await d.sync.arrived(host.vault);
  expect(d.here("p4")).toEqual({});
  expect(d.firefox.some((x) => x.includes("p4"))).toBe(false);
  d.containers.add("p4");
  await d.sync.refresh();
  expect(d.here("p4")).toEqual({ [`${A} geolocation`]: "allow" });
});

it("a synced profile removed here tombstones its decisions; a never-synced one tombstones nothing", async () => {
  state = { ...state, spaces: [...state.spaces, space("s2", "p2", false)] };
  const d = device({ p2: { [`${A} notifications`]: "allow" }, p3: { [`${B} midi`]: "allow" } });
  await d.sync.refresh();
  // The space is deleted: it leaves the synced set, then the store removes its profile.
  state = { ...state, spaces: state.spaces.filter((s) => s.id !== "s2") };
  await d.perms.removeProfile("p2");
  await d.perms.removeProfile("p3");
  await d.sync.refresh();
  expect(tombs()).toEqual([id(A, "notifications", "p2")]);
});

it("an invalid record is skipped while the rest of the batch applies", async () => {
  const d = device();
  await d.sync.refresh();
  host.vault = [
    { kind: K, id: id(A, "midi"), v, data: { value: "maybe" } },
    { kind: K, id: id(A, "notifications"), v, data: { value: "allow", extra: 1 } },
    { kind: K, id: `default|javascript:alert(1)|midi`, v, data: { value: "allow" } },
    rec(id(B, "drm"), "deny"),
  ];
  await d.sync.arrived(host.vault);
  expect(d.here()).toEqual({ [`${B} drm`]: "deny" });
});

it("an arrival for a decision made here, its put not sent yet, waits behind it; one forgotten here stays forgotten", async () => {
  const d = device({ default: { [`${B} midi`]: "allow" } });
  await d.sync.refresh();
  host.failPut = true;
  await d.decide(A, "notifications", "deny");
  await d.perms.forget("default", B);
  await settle();
  host.failPut = false;
  await d.sync.arrived([rec(id(A, "notifications"), "allow"), rec(id(B, "midi"), "allow")]);
  expect(d.here()).toEqual({ [`${A} notifications`]: "deny" });
  await d.sync.refresh();
  expect(vaultValue(id(A, "notifications"))).toBe("deny");
  expect(tombs()).toEqual([id(B, "midi")]);
});

it("an unready engine is asked again by itself, a bounded number of times", async () => {
  device();
  host.answer = "unready";
  const d = device();
  await d.sync.refresh();
  let n = 0;
  while (timers.length && n < 500) {
    timers.shift()!();
    n++;
    await settle();
  }
  expect(n).toBe(120);
});

it("record ids and validation", () => {
  expect(parsePermissionRecordId(`default|${A}|midi`)).toEqual({ profile: "default", key: `${A} midi` });
  expect(parsePermissionRecordId(`default|${A}|screen-share`)).toBeNull();
  expect(parsePermissionRecordId(`default|${A}/x|midi`)).toBeNull();
  expect(parsePermissionRecordId(`bad profile|${A}|midi`)).toBeNull();
  expect(parsePermissionRecordId(`default|https://${"a".repeat(250)}.fr|midi`)).toBeNull();
  expect(validPermissionRecord({ value: "deny" })).toBe("deny");
  expect(validPermissionRecord({ value: "deny", x: 1 })).toBeNull();
  expect(validPermissionRecord(["deny"])).toBeNull();
});

it("a restart keeps its looks: a deny here is replaced by the allow another device put meanwhile, nothing put back", async () => {
  const looks = { text: null as string | null };
  const files = { default: { [`${A} notifications`]: "deny" as Decision } };
  const before = device(files, { looks });
  await before.sync.refresh();
  await settle();
  expect(vaultValue(id(A, "notifications"))).toBe("deny");
  // While this device is down, the other one forgets the site and allows it again.
  host.vault = [rec(id(A, "notifications"), "allow")];
  host.puts = [];
  const after = device(files, { looks });
  await after.sync.refresh();
  expect(after.here()).toEqual({ [`${A} notifications`]: "allow" });
  expect(host.puts).toEqual([]);
});

it("saved looks of another link are ignored: the restart merges, deny wins", async () => {
  const looks = { text: JSON.stringify({ vaultId: "OLD", looks: { default: { [`${A} notifications`]: "deny" } }, removed: [] }) };
  const d = device({ default: { [`${A} notifications`]: "deny" } }, { looks });
  host.vault = [rec(id(A, "notifications"), "allow")];
  await d.sync.refresh();
  await settle();
  expect(d.here()).toEqual({ [`${A} notifications`]: "deny" });
  expect(vaultValue(id(A, "notifications"))).toBe("deny");
  expect(JSON.parse(looks.text!).vaultId).toBe("V");
});

it("looks kept but the file lost or unreadable at start: nothing tombstoned, the vault's decisions come back", async () => {
  for (const file of ["{ not json", null]) {
    host = { answer: "on", vault: [], puts: [] };
    const looks = { text: null as string | null };
    await device({ default: { [`${A} notifications`]: "allow", [`${B} midi`]: "deny" } }, { looks }).sync.refresh();
    await settle();
    host.puts = [];
    const d = device(file === null ? {} : { default: file }, { looks });
    await d.sync.refresh();
    await settle();
    expect(tombs()).toEqual([]);
    expect(d.here()).toEqual({ [`${A} notifications`]: "allow", [`${B} midi`]: "deny" });
  }
});
