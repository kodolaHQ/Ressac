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

const person = (id: string, family: string, extra: Partial<PassportEntry> = {}): PassportEntry => ({
  id, field: "nom", value: { given: "Marc", family }, variants: [], origins: [], how: "typed", created: T1, updated: T1, ...extra,
});
const rec = (profile: string, e: PassportEntry): SyncRecord => ({ kind: "passport", id: passportRecordId(profile, e.id), v, data: e });

let state: BrowserState;
let host: { answer: "on" | "unready" | null; vault: SyncRecord[]; puts: Change[]; onPush?: () => void; failPut?: boolean; refuse?: boolean };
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
  state = { ...initialState(() => "x"), syncLinked: "V", syncSecrets: true };
  host = { answer: "on", vault: [], puts: [] };
  disk = new Map();
  calls = { update: [], pushes: [] };
  listeners = new Set();
  timers = [];
  const request = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === "sync.records") return host.answer === "on" ? { vaultId: "V", self: "me", records: structuredClone(host.vault) } : host.answer;
    if (method === "sync.put") {
      if (host.failPut) throw new Error("down");
      const changes = (params as { changes: Change[] }).changes;
      // As the host: a put the schema refuses (over 1000 changes) answers { ok: false }, nothing written.
      if (host.refuse || changes.length > 1000) return { ok: false, error: "invalid" };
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
  disk.set("default", { state: "ok", entries: [person("a", "Durand")] });
  host.vault = [rec("default", person("b", "Martin"))];
  for (const shut of [() => (state = { ...state, syncLinked: null }), () => (state = { ...state, syncSpacesChoice: { vaultId: "V" } as never }), () => (state = { ...state, syncSecrets: false }), () => (host.answer = null)]) {
    shut();
    await sync.refresh();
    await sync.arrived(host.vault);
    save("default", [person("a", "Durand"), person("c", "Leroy")]);
    await settle();
  }
  expect(host.puts).toEqual([]);
  expect(calls.update).toEqual([]);
});

it("an entry deleted while this device's passwords box is unchecked is never tombstoned: ticked again, it comes back", async () => {
  disk.set("default", { state: "ok", entries: [person("a", "Durand")] });
  host.vault = [rec("default", person("a", "Durand"))];
  await sync.refresh();
  await settle();
  state = { ...state, syncSecrets: false };
  save("default", []);
  await settle();
  state = { ...state, syncSecrets: true };
  await sync.refresh();
  await settle();
  expect(tombs()).toEqual([]);
});

it("link: the same entry on both sides takes the later value, with both sides' sites", async () => {
  disk.set("default", { state: "ok", entries: [person("a", "Durand", { origins: ["a.example"] })] });
  host.vault = [rec("default", person("a", "Martin", { updated: T2, origins: ["b.example"] }))];
  await sync.refresh();
  const merged = person("a", "Martin", { updated: T2, origins: ["a.example", "b.example"] });
  expect(here("default")).toEqual([merged]);
  expect(vaultData("default:a")).toEqual(merged);
  expect(calls.pushes).toEqual(["default"]);
  await settle();
  // The write's own signal: nothing more.
  expect(host.puts).toHaveLength(1);
});

it("a local twin of a vault entry under another id: one entry kept with the smaller id, the other tombstoned and gone here", async () => {
  disk.set("default", { state: "ok", entries: [person("b", "Durand")] });
  host.vault = [rec("default", person("a", "Durand", { origins: ["a.example"] }))];
  await sync.refresh();
  expect(here("default").map((e) => e.id)).toEqual(["a"]);
  expect(tombs()).toEqual(["default:b"]);
  expect(puts()).not.toContain("default:b");
});

it("a profile used only by a private space stays local; once a public space uses it, it syncs", async () => {
  state = { ...state, spaces: [...state.spaces, space("s2", "p2", true)] };
  disk.set("p2", { state: "ok", entries: [person("x", "Durand")] });
  host.vault = [rec("p2", person("y", "Martin"))];
  await sync.refresh();
  await sync.arrived(host.vault);
  save("p2", [person("x", "Durand"), person("z", "Leroy")]);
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
  host.vault = [rec("default", person("x", "Durand"))];
  await sync.refresh();
  await sync.arrived(host.vault);
  expect(calls.update).toEqual([]);
  expect(host.puts).toEqual([]);
  disk.set("default", { state: "ok", entries: [] });
  fire("default", true);
  await settle();
  expect(here("default")).toEqual([person("x", "Durand")]);
  expect(calls.pushes).toEqual(["default"]);
  expect(tombs()).toEqual([]);
});

it("echo: an applied entry is written and pushed, and its own signal puts nothing", async () => {
  host.vault = [rec("default", person("x", "Durand"))];
  await sync.arrived(host.vault);
  expect(here("default")).toEqual([person("x", "Durand")]);
  expect(calls.pushes).toEqual(["default"]);
  await settle();
  expect(host.puts).toEqual([]);
});

it("an applied entry's own signal never puts it back over a newer vault version", async () => {
  host.vault = [rec("default", person("x", "Durand"))];
  // The engine takes v2 between the write and its signal's pass.
  host.onPush = () => (host.vault = [rec("default", person("x", "Martin", { updated: T2 }))]);
  await sync.arrived([rec("default", person("x", "Durand"))]);
  host.onPush = undefined;
  await settle();
  expect(host.puts).toEqual([]);
});

it("a local delete tombstones; a vault entry never applied here (file unreadable then) is never tombstoned", async () => {
  disk.set("default", { state: "unreadable", entries: [] });
  host.vault = [rec("default", person("y", "Martin"))];
  await sync.refresh();
  // The keychain is back: the file reads again, with X.
  save("default", [person("x", "Durand")]);
  await settle();
  expect(puts()).toEqual(["default:x"]);
  save("default", []);
  await settle();
  expect(tombs()).toEqual(["default:x"]);
});

it("a delete made while the gate is shut is tombstoned when it opens, not written back", async () => {
  disk.set("default", { state: "ok", entries: [person("x", "Durand")] });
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
  disk.set("default", { state: "ok", entries: [person("x", "Durand")] });
  await sync.refresh();
  host.answer = "unready";
  save("default", []);
  await settle();
  host.answer = "on";
  host.vault = [rec("default", person("x", "Martin", { updated: T2 }))];
  await sync.arrived(host.vault);
  expect(here("default")).toEqual([]);
  await sync.refresh();
  expect(tombs()).toEqual(["default:x"]);
});

it("a delete noted under a link that changed since is never sent: the new link merges both ways", async () => {
  disk.set("default", { state: "ok", entries: [person("x", "Durand")] });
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
  expect(here("default")).toEqual([person("x", "Durand")]);
});

it("a local save touching only X while another device's Y arrives: Y ends as the vault's version, never put back", async () => {
  disk.set("default", { state: "ok", entries: [person("x", "Durand"), person("y", "Martin")] });
  await sync.refresh();
  host.puts = [];
  const y2 = person("y", "Leroy", { updated: T2 });
  host.vault = [...host.vault.filter((r) => r.id !== "default:y"), rec("default", y2)];
  const arrived = sync.arrived([rec("default", y2)]);
  save("default", [person("x", "Durand", { origins: ["a.example"] }), person("y", "Martin")]);
  await arrived;
  await settle();
  expect(here("default")).toEqual([person("x", "Durand", { origins: ["a.example"] }), y2]);
  expect(puts()).toEqual(["default:x"]);
  expect(vaultData("default:y")).toEqual(y2);
});

it("a local edit whose put failed is sent by the next pass, not taken back by the vault's copy", async () => {
  disk.set("default", { state: "ok", entries: [person("x", "Durand")] });
  await sync.refresh();
  host.failPut = true;
  save("default", [person("x", "Durand", { origins: ["a.example"] })]);
  await settle();
  host.failPut = false;
  await sync.refresh();
  expect(here("default")).toEqual([person("x", "Durand", { origins: ["a.example"] })]);
  expect(vaultData("default:x")).toEqual(person("x", "Durand", { origins: ["a.example"] }));
});

it("an arrival before the first reconcile invents no look: an entry edited offline still wins by its date", async () => {
  const x2 = person("x", "Leroy", { updated: T2 });
  disk.set("default", { state: "ok", entries: [x2] });
  host.vault = [rec("default", person("x", "Durand")), rec("default", person("y", "Martin"))];
  await sync.arrived([rec("default", person("y", "Martin"))]);
  await settle();
  await sync.refresh();
  expect(here("default")).toEqual([x2, person("y", "Martin")]);
  expect(vaultData("default:x")).toEqual(x2);
});

it("a move: a put in the target, a tombstone in the source", async () => {
  state = { ...state, spaces: [...state.spaces, space("s1", "p1", false)] };
  disk.set("default", { state: "ok", entries: [person("x", "Durand")] });
  await sync.refresh();
  host.puts = [];
  save("p1", [person("x", "Durand")]);
  save("default", []);
  await settle();
  expect(puts()).toEqual(["p1:x"]);
  expect(tombs()).toEqual(["default:x"]);
});

it("an invalid record (value too long, id of 200 characters) is skipped, a valid one in the batch applied", async () => {
  const long = person("l", "D".repeat(PASSPORT_LIMITS.value + 1));
  const id = person("i".repeat(200), "Leroy");
  host.vault = [rec("default", long), rec("default", id), rec("default", person("ok", "Durand"))];
  await sync.arrived(host.vault);
  expect(here("default").map((e) => e.id)).toEqual(["ok"]);
});

it("a vault tombstone removes the entry here; an arrival waits behind a local edit not sent yet", async () => {
  disk.set("default", { state: "ok", entries: [person("x", "Durand"), person("y", "Martin")] });
  await sync.refresh();
  host.vault = [...host.vault.filter((r) => r.id !== "default:x"), { kind: "passport", id: "default:x", v, del: true }];
  await sync.arrived([{ kind: "passport", id: "default:x", v, del: true }]);
  expect(here("default").map((e) => e.id)).toEqual(["y"]);
  await settle();
  // Another device's Y arrives, and a local edit of Y lands before that arrival's pass runs (its own pass queued behind).
  host.vault = [...host.vault.filter((r) => r.id !== "default:y"), rec("default", person("y", "Leroy"))];
  const arrived = sync.arrived([rec("default", person("y", "Leroy"))]);
  save("default", [person("y", "Martin", { origins: ["a.example"] })]);
  await arrived;
  await settle();
  expect(here("default")).toEqual([person("y", "Martin", { origins: ["a.example"] })]);
  expect(vaultData("default:y")).toEqual(person("y", "Martin", { origins: ["a.example"] }));
});

it("an unready engine is asked again by itself, a bounded number of times", async () => {
  disk.set("default", { state: "ok", entries: [person("x", "Durand")] });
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
  expect(parsePassportRecordId(42 as unknown as string)).toBeNull();
  expect(parsePassportRecordId("default:abc")).toEqual({ profile: "default", entryId: "abc" });
  expect(parsePassportRecordId("bad profile:abc")).toBeNull();
  expect(parsePassportRecordId("default:")).toBeNull();
  expect(parsePassportRecordId(`default:${"i".repeat(129)}`)).toBeNull();
  expect(validPassportRecord(person("a", "Durand"))).toEqual(person("a", "Durand"));
  for (const bad of [{ ...person("a", "Durand"), how: "magic" }, { ...person("a", "Durand"), updated: "hier" }, { ...person("a", "Durand"), extra: 1 }, { ...person("a", "Durand"), origins: Array.from({ length: 21 }, (_, i) => `s${i}.example`) }, null, []])
    expect(validPassportRecord(bad)).toBeNull();
});

it("folds are the same on every device: either order, one winner", () => {
  const a = person("a", "Durand", { origins: ["a.example"], updated: T1 });
  const b = person("b", "Durand", { origins: ["b.example"], variants: ["Marc DURAND"], updated: T2 });
  expect(foldTwins(a, b)).toEqual(foldTwins(b, a));
  expect(foldTwins(a, b)).toEqual({ kept: { ...b, id: "a", origins: ["a.example", "b.example"] }, gone: "b" });
  const full = Array.from({ length: PASSPORT_LIMITS.origins }, (_, i) => `s${i}.example`);
  expect(mergeEntry(person("a", "Durand", { origins: full, updated: T2 }), person("a", "Durand", { origins: ["z.example"] })).origins).toEqual(full);
});

it("a put the host refuses ({ ok: false }) is a failed put: the local edit goes with the next pass", async () => {
  disk.set("default", { state: "ok", entries: [person("x", "Durand")] });
  await sync.refresh();
  host.refuse = true;
  save("default", [person("x", "Durand", { origins: ["a.example"] })]);
  await settle();
  host.refuse = false;
  await sync.refresh();
  expect(vaultData("default:x")).toEqual(person("x", "Durand", { origins: ["a.example"] }));
});
