import { beforeEach, expect, it } from "vitest";
import { createPassportSync, foldTwins, mergeEntry, parsePassportRecordId, passportRecordId, validPassportRecord } from "../../chrome/store/sync-passport";
import { PASSPORT_LIMITS, type PassportEntry } from "../../chrome/shims/kernel";
import { initialState } from "../../core/state/initial-state";
import type { BrowserState, Space } from "../../shared/model";
import type { SyncRecord } from "../../shared/sync";

type Change = { kind: string; id: string; del?: true; data?: unknown };
type Disk = { state: "ok" | "unreadable" | "newer"; entries: PassportEntry[] };
const v = { c: 1, d: "other" };
const T1 = "2026-12-01T10:00:00.000Z";
const T2 = "2026-12-02T10:00:00.000Z";

const nom = (id: string, family: string, extra: Partial<PassportEntry> = {}): PassportEntry => ({
  id, field: "nom", value: { given: "Marc", family }, variants: [], origins: [], how: "typed", created: T1, updated: T1, ...extra,
});
const rec = (profile: string, e: PassportEntry): SyncRecord => ({ kind: "passport", id: passportRecordId(profile, e.id), v, data: e });

let state: BrowserState;
let host: { answer: "on" | "unready" | null; vault: SyncRecord[]; puts: Change[]; onPush?: () => void };
let disk: Map<string, Disk>;
let calls: { update: string[]; pushes: string[] };
let listeners: Set<(p: string, aside: boolean) => void>;
let timers: (() => void)[];
let sync: ReturnType<typeof createPassportSync>;

const space = (id: string, profile: string, priv: boolean): Space => ({ ...state.spaces[0]!, id, name: id, profile, private: priv });
const fire = (p: string, aside = false) => listeners.forEach((cb) => cb(p, aside));
/** A local save, as Réglages makes it: the file changes, then the store tells. */
const save = (p: string, entries: PassportEntry[]) => {
  disk.set(p, { state: "ok", entries });
  fire(p);
};
const here = (p: string) => disk.get(p)?.entries ?? [];
const puts = () => host.puts.filter((c) => !c.del).map((c) => c.id);
const tombs = () => host.puts.filter((c) => c.del).map((c) => c.id);
const vaultData = (id: string) => (host.vault.find((r) => r.id === id) as { data?: unknown } | undefined)?.data;

beforeEach(() => {
  state = { ...initialState(() => "x"), syncLinked: "V" };
  host = { answer: "on", vault: [], puts: [] };
  disk = new Map();
  calls = { update: [], pushes: [] };
  listeners = new Set();
  timers = [];
  const request = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === "sync.records") return host.answer === "on" ? { vaultId: "V", self: "me", records: structuredClone(host.vault) } : host.answer;
    if (method === "sync.put") {
      const changes = (params as { changes: Change[] }).changes;
      host.puts.push(...changes);
      for (const c of changes) host.vault = [...host.vault.filter((r) => r.id !== c.id), { kind: c.kind, id: c.id, v, ...(c.del ? { del: true as const } : { data: c.data }) }];
      return null;
    }
    throw new Error(method);
  };
  const read = (p: string): Disk => disk.get(p) ?? { state: "ok", entries: [] };
  sync = createPassportSync({
    request,
    state: () => state,
    setTimer: ((f: () => void) => (timers.push(f), 0)) as unknown as typeof setTimeout,
    push: async (p) => {
      calls.pushes.push(p);
      host.onPush?.();
      return { uncovered: 0 };
    },
    files: {
      load: async (p) => ({ profile: p, ...structuredClone(read(p)), dropped: 0, revision: "" }),
      // As the store: refused on a file that is not ok, a write tells the listeners.
      update: async (p, change) => {
        calls.update.push(p);
        const d = read(p);
        if (d.state !== "ok") return { ok: false };
        const entries = structuredClone(d.entries);
        const next = change(entries);
        if (!next) return { ok: false };
        if (next === entries) return { ok: true, entries, written: false };
        disk.set(p, { state: "ok", entries: structuredClone(next) });
        fire(p);
        return { ok: true, entries: next, written: true };
      },
      onWritten: (cb) => {
        listeners.add(cb);
        return () => void listeners.delete(cb);
      },
    },
  });
});

// The fakes answer at once: a few macrotasks let the bridge's chain finish.
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

it("gate shut (not linked, a merge choice pending, the engine silent): nothing goes out nor in", async () => {
  disk.set("default", { state: "ok", entries: [nom("a", "Durand")] });
  host.vault = [rec("default", nom("b", "Martin"))];
  for (const shut of [() => (state = { ...state, syncLinked: null }), () => (state = { ...state, syncSpacesChoice: { vaultId: "V" } as never }), () => (host.answer = null)]) {
    shut();
    await sync.refresh();
    await sync.arrived(host.vault);
    save("default", [nom("a", "Durand"), nom("c", "Leroy")]);
    await settle();
  }
  expect(host.puts).toEqual([]);
  expect(calls.update).toEqual([]);
});

it("link: the same entry on both sides takes the later value, with both sides' sites", async () => {
  disk.set("default", { state: "ok", entries: [nom("a", "Durand", { origins: ["a.example"] })] });
  host.vault = [rec("default", nom("a", "Martin", { updated: T2, origins: ["b.example"] }))];
  await sync.refresh();
  const merged = nom("a", "Martin", { updated: T2, origins: ["a.example", "b.example"] });
  expect(here("default")).toEqual([merged]);
  expect(vaultData("default:a")).toEqual(merged);
  expect(calls.pushes).toEqual(["default"]);
  await settle();
  // The write's own signal: nothing more.
  expect(host.puts).toHaveLength(1);
});

it("a local twin of a vault entry under another id: one entry kept with the smaller id, the other tombstoned and gone here", async () => {
  disk.set("default", { state: "ok", entries: [nom("b", "Durand")] });
  host.vault = [rec("default", nom("a", "Durand", { origins: ["a.example"] }))];
  await sync.refresh();
  expect(here("default").map((e) => e.id)).toEqual(["a"]);
  expect(tombs()).toEqual(["default:b"]);
  expect(puts()).not.toContain("default:b");
});

it("a profile used only by a private space stays local; once a public space uses it, it syncs", async () => {
  state = { ...state, spaces: [...state.spaces, space("s2", "p2", true)] };
  disk.set("p2", { state: "ok", entries: [nom("x", "Durand")] });
  host.vault = [rec("p2", nom("y", "Martin"))];
  await sync.refresh();
  await sync.arrived(host.vault);
  save("p2", [nom("x", "Durand"), nom("z", "Leroy")]);
  await settle();
  expect(host.puts).toEqual([]);
  expect(calls.update).not.toContain("p2");
  state = { ...state, spaces: [...state.spaces, space("s3", "p2", false)] };
  await sync.refresh();
  expect(here("p2").map((e) => e.id).sort()).toEqual(["x", "y", "z"]);
  expect(puts().sort()).toEqual(["p2:x", "p2:z"]);
});

it("an unreadable passport: arrivals wait; once set aside (empty, ok) the vault's entries fill it, nothing tombstoned", async () => {
  disk.set("default", { state: "unreadable", entries: [] });
  host.vault = [rec("default", nom("x", "Durand"))];
  await sync.refresh();
  await sync.arrived(host.vault);
  expect(calls.update).toEqual([]);
  expect(host.puts).toEqual([]);
  disk.set("default", { state: "ok", entries: [] });
  fire("default", true);
  await settle();
  expect(here("default")).toEqual([nom("x", "Durand")]);
  expect(calls.pushes).toEqual(["default"]);
  expect(tombs()).toEqual([]);
});

it("echo: an applied entry is written and pushed, and its own signal puts nothing", async () => {
  host.vault = [rec("default", nom("x", "Durand"))];
  await sync.arrived(host.vault);
  expect(here("default")).toEqual([nom("x", "Durand")]);
  expect(calls.pushes).toEqual(["default"]);
  await settle();
  expect(host.puts).toEqual([]);
});

it("an applied entry's own signal never puts it back over a newer vault version", async () => {
  host.vault = [rec("default", nom("x", "Durand"))];
  // The engine takes v2 between the write and its signal's pass.
  host.onPush = () => (host.vault = [rec("default", nom("x", "Martin", { updated: T2 }))]);
  await sync.arrived([rec("default", nom("x", "Durand"))]);
  host.onPush = undefined;
  await settle();
  expect(host.puts).toEqual([]);
});

it("a local delete tombstones; a vault entry never applied here (file unreadable then) is never tombstoned", async () => {
  disk.set("default", { state: "unreadable", entries: [] });
  host.vault = [rec("default", nom("y", "Martin"))];
  await sync.refresh();
  // The keychain is back: the file reads again, with X.
  save("default", [nom("x", "Durand")]);
  await settle();
  expect(puts()).toEqual(["default:x"]);
  save("default", []);
  await settle();
  expect(tombs()).toEqual(["default:x"]);
});

it("a delete made while the gate is shut is tombstoned when it opens, not written back", async () => {
  disk.set("default", { state: "ok", entries: [nom("x", "Durand")] });
  await sync.refresh();
  host.answer = "unready";
  save("default", []);
  await settle();
  expect(tombs()).toEqual([]);
  host.answer = "on";
  await sync.refresh();
  expect(here("default")).toEqual([]);
  expect(tombs()).toEqual(["default:x"]);
});

it("an arrival for an entry deleted here, its tombstone not sent yet, does not bring it back", async () => {
  disk.set("default", { state: "ok", entries: [nom("x", "Durand")] });
  await sync.refresh();
  host.answer = "unready";
  save("default", []);
  await settle();
  host.answer = "on";
  host.vault = [rec("default", nom("x", "Martin", { updated: T2 }))];
  await sync.arrived(host.vault);
  expect(here("default")).toEqual([]);
  await sync.refresh();
  expect(tombs()).toEqual(["default:x"]);
});

it("a delete noted under a link that changed since is never sent: the new link merges both ways", async () => {
  disk.set("default", { state: "ok", entries: [nom("x", "Durand")] });
  await sync.refresh();
  host.answer = "unready";
  save("default", []);
  await settle();
  host.answer = "on";
  state = { ...state, syncLinked: null };
  await sync.refresh();
  state = { ...state, syncLinked: "V" };
  await sync.refresh();
  expect(tombs()).toEqual([]);
  expect(here("default")).toEqual([nom("x", "Durand")]);
});

it("a move: a put in the target, a tombstone in the source", async () => {
  state = { ...state, spaces: [...state.spaces, space("s1", "p1", false)] };
  disk.set("default", { state: "ok", entries: [nom("x", "Durand")] });
  await sync.refresh();
  host.puts = [];
  save("p1", [nom("x", "Durand")]);
  save("default", []);
  await settle();
  expect(puts()).toEqual(["p1:x"]);
  expect(tombs()).toEqual(["default:x"]);
});

it("an invalid record (value too long, id of 200 characters) is skipped, a valid one in the batch applied", async () => {
  const long = nom("l", "D".repeat(PASSPORT_LIMITS.value + 1));
  const id = nom("i".repeat(200), "Leroy");
  host.vault = [rec("default", long), rec("default", id), rec("default", nom("ok", "Durand"))];
  await sync.arrived(host.vault);
  expect(here("default").map((e) => e.id)).toEqual(["ok"]);
});

it("a vault tombstone removes the entry here; an arrival waits behind a local edit not sent yet", async () => {
  disk.set("default", { state: "ok", entries: [nom("x", "Durand"), nom("y", "Martin")] });
  await sync.refresh();
  host.vault = [...host.vault.filter((r) => r.id !== "default:x"), { kind: "passport", id: "default:x", v, del: true }];
  await sync.arrived([{ kind: "passport", id: "default:x", v, del: true }]);
  expect(here("default").map((e) => e.id)).toEqual(["y"]);
  await settle();
  // Another device's Y arrives, and a local edit of Y lands before that arrival's pass runs (its own pass queued behind).
  host.vault = [...host.vault.filter((r) => r.id !== "default:y"), rec("default", nom("y", "Leroy"))];
  const arrived = sync.arrived([rec("default", nom("y", "Leroy"))]);
  save("default", [nom("y", "Martin", { origins: ["a.example"] })]);
  await arrived;
  await settle();
  expect(here("default")).toEqual([nom("y", "Martin", { origins: ["a.example"] })]);
  expect(vaultData("default:y")).toEqual(nom("y", "Martin", { origins: ["a.example"] }));
});

it("an unready engine is asked again by itself, a bounded number of times", async () => {
  disk.set("default", { state: "ok", entries: [nom("x", "Durand")] });
  host.answer = "unready";
  await sync.refresh();
  expect(timers).toHaveLength(1);
  host.answer = "on";
  timers.splice(0).forEach((f) => f());
  await settle();
  expect(puts()).toEqual(["default:x"]);
  host.answer = "unready";
  for (let i = 0; i < 200; i++) {
    await sync.refresh();
    timers.splice(0).forEach((f) => f());
    await settle();
  }
  expect(timers).toHaveLength(0);
});

it("record ids and validation", () => {
  expect(parsePassportRecordId("default:abc")).toEqual({ profile: "default", entryId: "abc" });
  expect(parsePassportRecordId("bad profile:abc")).toBeNull();
  expect(parsePassportRecordId("default:")).toBeNull();
  expect(parsePassportRecordId(`default:${"i".repeat(129)}`)).toBeNull();
  expect(validPassportRecord(nom("a", "Durand"))).toEqual(nom("a", "Durand"));
  for (const bad of [{ ...nom("a", "Durand"), how: "magic" }, { ...nom("a", "Durand"), updated: "hier" }, { ...nom("a", "Durand"), extra: 1 }, { ...nom("a", "Durand"), origins: Array.from({ length: 21 }, (_, i) => `s${i}.example`) }, null, []])
    expect(validPassportRecord(bad)).toBeNull();
});

it("folds are the same on every device: either order, one winner", () => {
  const a = nom("a", "Durand", { origins: ["a.example"], updated: T1 });
  const b = nom("b", "Durand", { origins: ["b.example"], variants: ["Marc DURAND"], updated: T2 });
  expect(foldTwins(a, b)).toEqual(foldTwins(b, a));
  expect(foldTwins(a, b)).toEqual({ kept: { ...b, id: "a", origins: ["a.example", "b.example"] }, gone: "b" });
  const full = Array.from({ length: PASSPORT_LIMITS.origins }, (_, i) => `s${i}.example`);
  expect(mergeEntry(nom("a", "Durand", { origins: full, updated: T2 }), nom("a", "Durand", { origins: ["z.example"] })).origins).toEqual(full);
});
