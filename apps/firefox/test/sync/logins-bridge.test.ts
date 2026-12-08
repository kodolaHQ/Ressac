import { beforeEach, expect, it } from "vitest";
import { CONNECTIONS_ORIGIN } from "../../chrome/passwords/settings";
import { createLoginsSync, LOGIN_EXISTS, loginKey, LOGINS_FLUSH_MS, validLogin, type LocalLogin } from "../../chrome/store/sync-logins";
import { initialState } from "../../core/state/initial-state";
import type { BrowserState } from "../../shared/model";
import type { SyncRecord } from "../../shared/sync";

type Change = { kind: string; id: string; del?: true; data?: unknown };
const v = { c: 1, d: "other" };

const login = (guid: string, extra: Partial<LocalLogin> = {}): LocalLogin => ({
  guid,
  origin: "https://exemple.fr",
  formActionOrigin: "https://exemple.fr",
  httpRealm: null,
  username: `user-${guid}`,
  password: "pw",
  usernameField: "u",
  passwordField: "p",
  timeCreated: 1,
  timePasswordChanged: 1,
  ...extra,
});
const dataOf = ({ guid: _, ...d }: LocalLogin) => d;
const rec = (l: LocalLogin): SyncRecord => ({ kind: "login", id: l.guid, v, data: dataOf(l) });
const tomb = (id: string): SyncRecord => ({ kind: "login", id, v, del: true });

let state: BrowserState;
let host: { answer: "on" | "unready" | null; vault: SyncRecord[]; puts: Change[]; vaultId?: string; onPut?: () => void; refuse?: boolean };
let local: Map<string, LocalLogin>;
let calls: { syncAll: number; syncPut: string[]; remove: string[] };
let primary: boolean;
let failWrite: Set<string>;
let timers: (() => void)[];
let sync: ReturnType<typeof createLoginsSync>;

beforeEach(() => {
  state = { ...initialState(() => "x"), syncLinked: "V", syncSecrets: true };
  host = { answer: "on", vault: [], puts: [] };
  local = new Map();
  calls = { syncAll: 0, syncPut: [], remove: [] };
  primary = false;
  failWrite = new Set();
  timers = [];
  const request = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === "sync.records") return host.answer === "on" ? { vaultId: host.vaultId ?? "V", self: "me", records: structuredClone(host.vault) } : host.answer;
    if (method === "sync.put") {
      host.onPut?.();
      const changes = (params as { changes: Change[] }).changes;
      // As the host: a put the schema refuses (over 1000 changes) answers { ok: false }, nothing written.
      if (host.refuse || changes.length > 1000) return { ok: false, error: "invalid" };
      host.puts.push(...changes);
      for (const c of changes) host.vault = [...host.vault.filter((r) => r.id !== c.id), { kind: c.kind, id: c.id, v, ...(c.del ? { del: true as const } : { data: c.data }) }];
      return null;
    }
    throw new Error(method);
  };
  sync = createLoginsSync({
    request,
    state: () => state,
    // Each timer runs when the test calls tick().
    setTimer: ((f: () => void) => (timers.push(f), 0)) as unknown as typeof setTimeout,
    logins: {
      async syncAll() {
        calls.syncAll++;
        return [...local.values()].map((l) => ({ ...l }));
      },
      // As Firefox: a login of another guid for the same origin, realm and username is refused.
      async syncPut(l) {
        calls.syncPut.push(l.guid);
        if (failWrite.delete(l.guid)) throw new Error("NS_ERROR_FAILURE");
        if ([...local.values()].some((x) => x.guid !== l.guid && loginKey(x) === loginKey(l))) throw new Error(LOGIN_EXISTS);
        local.set(l.guid, { ...l });
      },
      async remove(guid) {
        calls.remove.push(guid);
        if (!local.delete(guid)) throw new Error("missing");
      },
      primaryPassword: () => primary,
    },
  });
});

// The fakes answer at once: a few macrotasks let the bridge's chain finish.
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const tick = async () => {
  for (const f of timers.splice(0)) f();
  await settle();
};
const put = (...ls: LocalLogin[]) => ls.forEach((l) => local.set(l.guid, l));

it("gate shut (not linked, a merge choice pending, or this device's passwords box unchecked): nothing goes out nor in", async () => {
  put(login("g1"));
  for (const s of [{ ...state, syncLinked: null }, { ...state, syncSpacesChoice: { spaces: 1, essentials: 0 } }, { ...state, syncSecrets: false }]) {
    state = s;
    await sync.refresh();
    sync.changed("add", ["g1"]);
    await tick();
    await sync.arrived([rec(login("g9", { username: "other" }))]);
  }
  expect(host.puts).toEqual([]);
  expect(calls.syncPut).toEqual([]);
});

it("linking with an empty vault puts every local login once, never the calendar ones nor a non-web origin", async () => {
  put(login("g1"), login("g2", { username: "b" }), login("cal", { origin: CONNECTIONS_ORIGIN, formActionOrigin: null, httpRealm: "x" }), login("js", { origin: "javascript:x" }));
  await sync.refresh();
  await sync.refresh();
  expect(host.puts.map((c) => c.id).sort()).toEqual(["g1", "g2"]);
  expect(host.puts[0]).toEqual({ kind: "login", id: "g1", data: dataOf(login("g1")) });
});

it("same guid on both sides: the later password change wins, the vault on a tie", async () => {
  put(login("g1", { password: "new", timePasswordChanged: 9 }), login("g2", { password: "old", timePasswordChanged: 1 }), login("g3", { username: "here" }));
  host.vault = [rec(login("g1", { password: "old", timePasswordChanged: 5 })), rec(login("g2", { password: "new", timePasswordChanged: 5 })), rec(login("g3", { username: "there" }))];
  await sync.refresh();
  expect(host.puts).toEqual([{ kind: "login", id: "g1", data: dataOf(login("g1", { password: "new", timePasswordChanged: 9 })) }]);
  expect(local.get("g2")!.password).toBe("new");
  expect(local.get("g3")!.username).toBe("there");
});

it("same origin and username under two guids: the later one is kept on both sides, the other tombstoned and removed", async () => {
  put(login("g1", { username: "a", timePasswordChanged: 5 }));
  host.vault = [rec(login("g2", { username: "a", timePasswordChanged: 9 }))];
  await sync.refresh();
  expect([...local.keys()]).toEqual(["g2"]);
  expect(host.puts).toContainEqual({ kind: "login", id: "g1", del: true });
});

it("the mirror fold: the local login is later, it stays and the vault's twin is tombstoned", async () => {
  put(login("g1", { username: "a", timePasswordChanged: 9 }));
  host.vault = [rec(login("g2", { username: "a", timePasswordChanged: 5 }))];
  await sync.refresh();
  expect([...local.keys()]).toEqual(["g1"]);
  expect(host.puts).toContainEqual({ kind: "login", id: "g2", del: true });
  expect(host.puts).toContainEqual({ kind: "login", id: "g1", data: dataOf(login("g1", { username: "a", timePasswordChanged: 9 })) });
});

it("a vault tombstone removes the local login, and nothing is put", async () => {
  put(login("g1"));
  host.vault = [tomb("g1")];
  await sync.refresh();
  expect(local.size).toBe(0);
  expect(host.puts).toEqual([]);
});

it("echo: a login applied from the vault is not put back when its add signal comes", async () => {
  const g3 = login("g3");
  host.vault = [rec(g3)];
  await sync.arrived([rec(g3)]);
  expect(calls.syncPut).toEqual(["g3"]);
  sync.changed("add", ["g3"]);
  await tick();
  expect(host.puts).toEqual([]);
});

it("three modifies within the window are one put; a remove is a tombstone", async () => {
  put(login("g1"));
  host.vault = [rec(login("g1"))];
  for (const p of ["a", "b", "c"]) {
    local.set("g1", login("g1", { password: p, timePasswordChanged: 2 }));
    sync.changed("modify", ["g1"]);
  }
  expect(timers.length).toBe(1);
  await tick();
  expect(host.puts).toEqual([{ kind: "login", id: "g1", data: dataOf(login("g1", { password: "c", timePasswordChanged: 2 })) }]);
  local.delete("g1");
  sync.changed("remove", ["g1"]);
  await tick();
  expect(host.puts.at(-1)).toEqual({ kind: "login", id: "g1", del: true });
});

it("an unready vault (seal key lost, re-read running): nothing put, nothing removed", async () => {
  put(login("g1"));
  host.vault = [tomb("g1")];
  host.answer = "unready";
  await sync.refresh();
  sync.changed("add", ["g1"]);
  await tick();
  expect(host.puts).toEqual([]);
  expect(calls.remove).toEqual([]);
  expect(local.has("g1")).toBe(true);
});

it("once ready again, a local login the vault lost is put back, never removed (the bridge asks again by itself)", async () => {
  put(login("g1"));
  host.answer = "unready";
  await sync.refresh();
  host.answer = "on";
  await tick();
  expect(host.puts).toEqual([{ kind: "login", id: "g1", data: dataOf(login("g1")) }]);
  expect(local.has("g1")).toBe(true);
});

it("a Firefox primary password: no read, no apply, no put", async () => {
  primary = true;
  put(login("g1"));
  await sync.refresh();
  await sync.arrived([rec(login("g9", { username: "z" }))]);
  sync.changed("add", ["g1"]);
  await tick();
  expect(calls.syncAll).toBe(0);
  expect(calls.syncPut).toEqual([]);
  expect(host.puts).toEqual([]);
});

it("an invalid arriving record is skipped, the valid one applied", async () => {
  const bad = rec(login("bad", { password: "x".repeat(5000) }));
  const good = rec(login("ok", { username: "fine" }));
  host.vault = [bad, good];
  await sync.arrived([bad, good]);
  expect(calls.syncPut).toEqual(["ok"]);
});

it("an arriving login refused as a twin of a local one folds: the later one stays", async () => {
  put(login("g1", { username: "a", timePasswordChanged: 2 }));
  host.vault = [rec(login("g1", { username: "a", timePasswordChanged: 2 })), rec(login("g2", { username: "a", timePasswordChanged: 7 }))];
  await sync.arrived([rec(login("g2", { username: "a", timePasswordChanged: 7 }))]);
  expect([...local.keys()]).toEqual(["g2"]);
  expect(host.puts).toEqual([{ kind: "login", id: "g1", del: true }]);
});

it("validLogin: a form login and an http-auth login pass; both kinds, extra keys or a negative time do not", () => {
  const form = dataOf(login("g"));
  const auth = { ...form, formActionOrigin: null, httpRealm: "Zone" };
  expect(validLogin(form)).toEqual(form);
  expect(validLogin(auth)).toEqual(auth);
  expect(validLogin({ ...form, formActionOrigin: "" })).not.toBeNull();
  expect(validLogin({ ...form, httpRealm: "Zone" })).toBeNull();
  expect(validLogin({ ...form, extra: 1 })).toBeNull();
  expect(validLogin({ ...form, timePasswordChanged: -1 })).toBeNull();
  expect(validLogin({ ...form, timePasswordChanged: 0 })).toBeNull();
  expect(validLogin({ ...form, timeCreated: 0 })).toBeNull();
  expect(validLogin({ ...form, origin: "https://exemple.fr/path" })).toBeNull();
  expect(validLogin({ ...form, password: "" })).toBeNull();
  expect(validLogin(null)).toBeNull();
});

it("LOGINS_FLUSH_MS is a second", () => expect(LOGINS_FLUSH_MS).toBe(1000));

it("steady state: an arriving login wins over the local copy whatever the dates, unless a local edit waits to go out", async () => {
  put(login("g1", { password: "here", timePasswordChanged: 9 }), login("g2", { password: "here", timePasswordChanged: 1 }));
  // The engine holds what it applies.
  host.vault = [rec(login("g1", { password: "there", timePasswordChanged: 5 })), rec(login("g2", { password: "there", timePasswordChanged: 5 }))];
  await sync.arrived([rec(login("g1", { password: "there", timePasswordChanged: 5 }))]);
  expect(local.get("g1")!.password).toBe("there");
  local.set("g2", login("g2", { password: "edited", timePasswordChanged: 1 }));
  sync.changed("modify", ["g2"]);
  await sync.arrived([rec(login("g2", { password: "there", timePasswordChanged: 5 }))]);
  expect(local.get("g2")!.password).toBe("edited");
  await tick();
  expect(host.puts).toEqual([{ kind: "login", id: "g2", data: dataOf(login("g2", { password: "edited", timePasswordChanged: 1 })) }]);
});

it("an applied login's own signal never puts it back over a newer vault version", async () => {
  const v1 = login("g1", { password: "v1", timePasswordChanged: 9 });
  host.vault = [rec(v1)];
  await sync.arrived([rec(v1)]);
  sync.changed("modify", ["g1"]);
  host.vault = [rec(login("g1", { password: "v2", timePasswordChanged: 3 }))];
  await tick();
  expect(host.puts).toEqual([]);
});

it("an unready engine is asked again a bounded number of times, then only sync.changed brings it back", async () => {
  host.answer = "unready";
  await sync.refresh();
  let rounds = 0;
  while (timers.length && rounds < 1000) {
    await tick();
    rounds++;
  }
  expect(rounds).toBeGreaterThan(1);
  expect(rounds).toBeLessThan(1000);
});

it("a remove made while the gate is shut is not undone when it opens: tombstoned, not written back", async () => {
  put(login("g1"));
  host.vault = [rec(login("g1"))];
  primary = true;
  local.delete("g1");
  sync.changed("remove", ["g1"]);
  await tick();
  expect(host.puts).toEqual([]);
  primary = false;
  await sync.refresh();
  expect(host.puts).toEqual([{ kind: "login", id: "g1", del: true }]);
  expect(local.has("g1")).toBe(false);
  expect(calls.syncPut).toEqual([]);
});

it("a write failing for another reason than a twin folds nothing and is retried later", async () => {
  put(login("g1", { username: "a" }));
  host.vault = [rec(login("g1", { username: "a" })), rec(login("g5", { username: "b" }))];
  failWrite.add("g5");
  await sync.refresh();
  expect(host.puts).toEqual([]);
  expect(local.has("g5")).toBe(false);
  await tick();
  expect(local.has("g5")).toBe(true);
  expect(local.has("g1")).toBe(true);
  expect(host.puts).toEqual([]);
});

it("a remove noted while unlinked, or under a link that changed since, is never sent: the link merges both ways", async () => {
  host.vault = [rec(login("g1")), rec(login("g2", { username: "b" }))];
  put(login("g1"), login("g2", { username: "b" }));
  state = { ...state, syncLinked: null };
  local.delete("g1");
  sync.changed("remove", ["g1"]);
  await tick();
  primary = true;
  state = { ...state, syncLinked: "V" };
  local.delete("g2");
  sync.changed("remove", ["g2"]);
  await tick();
  state = { ...state, syncLinked: null };
  await sync.refresh();
  state = { ...state, syncLinked: "V" };
  primary = false;
  await sync.refresh();
  expect(host.puts).toEqual([]);
  expect(local.has("g1") && local.has("g2")).toBe(true);
});

it("a remove made with this device's passwords box unchecked is never sent: ticked again, the vault's copy comes back", async () => {
  host.vault = [rec(login("g1"))];
  put(login("g1"));
  state = { ...state, syncSecrets: false };
  local.delete("g1");
  sync.changed("remove", ["g1"]);
  await tick();
  state = { ...state, syncSecrets: true };
  await sync.refresh();
  expect(host.puts).toEqual([]);
  expect(local.has("g1")).toBe(true);
});

it("an arrival queued behind a flush writes the vault's current copy, not its older record", async () => {
  put(login("g1"));
  host.vault = [rec(login("g1"))];
  local.set("g1", login("g1", { password: "edit", timePasswordChanged: 2 }));
  sync.changed("modify", ["g1"]);
  for (const f of timers.splice(0)) f();
  const done = sync.arrived([rec(login("g1", { password: "old", timePasswordChanged: 1 }))]);
  await done;
  expect(host.puts).toEqual([{ kind: "login", id: "g1", data: dataOf(login("g1", { password: "edit", timePasswordChanged: 2 })) }]);
  expect(local.get("g1")!.password).toBe("edit");
});

it("a remove whose put failed during a relink is not requeued under the new link", async () => {
  put(login("g1"));
  host.vault = [rec(login("g1"))];
  local.delete("g1");
  sync.changed("remove", ["g1"]);
  host.onPut = () => {
    host.onPut = undefined;
    state = { ...state, syncLinked: "W" };
    host.vaultId = "W";
    void sync.refresh();
    throw new Error("vault away");
  };
  await tick();
  await sync.refresh();
  expect(host.puts).toEqual([]);
  expect(local.has("g1")).toBe(true);
});

it("a primary password reset (token reset, then every login removed) tombstones nothing: the vault fills them back", async () => {
  put(login("g1"), login("g2", { username: "b" }));
  host.vault = [rec(login("g1")), rec(login("g2", { username: "b" }))];
  primary = true;
  await sync.refresh();
  primary = false;
  local.clear();
  sync.changed("remove", ["g1", "g2"]);
  await tick();
  await sync.refresh();
  expect(host.puts).toEqual([]);
  expect([...local.keys()].sort()).toEqual(["g1", "g2"]);
});

it("more than 1000 logins go out in batches the host accepts", async () => {
  for (let i = 0; i < 1500; i++) put(login(`g${i}`, { username: `u${i}` }));
  await sync.refresh();
  expect(new Set(host.puts.map((c) => c.id)).size).toBe(1500);
});

it("a put the host refuses ({ ok: false }) is a failed put: the remove waits and goes with the next pass", async () => {
  put(login("g1"));
  host.vault = [rec(login("g1"))];
  host.refuse = true;
  local.delete("g1");
  sync.changed("remove", ["g1"]);
  await tick();
  host.refuse = false;
  await sync.refresh();
  expect(host.puts).toEqual([{ kind: "login", id: "g1", del: true }]);
  expect(local.has("g1")).toBe(false);
});
