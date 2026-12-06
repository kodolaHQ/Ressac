import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CHATS_EVERY_MS, createChatsSync } from "../../host/sync-chats";
import { ChatStore, type ChatRecord } from "../../core/agent/chat-store";
import { chatChanges } from "../../core/sync/chats";
import type { Change } from "../../core/sync/spaces";
import type { SyncRecord } from "../../shared/sync";
import type { ChatItem } from "../../shared/chat";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const msg = (id: string, text = id): ChatItem => ({ kind: "agent", id, text });
const chat = (id: string, items: ChatItem[], extra: Partial<ChatRecord> = {}): ChatRecord => ({
  id, title: "T", engine: "claude", profile: "p", mode: "browser", state: "paused", updatedAt: NOW, messages: 0,
  windowId: null, spaceId: "pub", items, ...extra,
});

let dir: string;
let store: ChatStore;
let vault: SyncRecord[];
let puts: Change[][];
let installed: ChatRecord[];
let dropped: string[];
let pulls: string[][];
let timers: (() => void)[];
let n: number;
let bridge: ReturnType<typeof createChatsSync>;
/** The folder is away: puts wait in `held`, and `records()` shows them with the previous record's version, as the engine does. */
let away: boolean;
let held: Map<string, Change>;
const back = () => {
  away = false;
  write([...held.values()], "me");
  held.clear();
};
function overlaid(): SyncRecord[] {
  const out = new Map(vault.map((r) => [`${r.kind}/${r.id}`, r]));
  for (const [key, c] of held) {
    const prev = out.get(key);
    const data = !c.del && prev?.data && c.data ? { ...(prev.data as object), ...(c.data as object) } : c.data;
    out.set(key, { kind: c.kind, id: c.id, v: prev?.v ?? { c: n + 1, d: "me" }, ...(c.del ? { del: true as const } : { data }) });
  }
  return [...out.values()];
}

/** What `device` would put for `rec`, written straight into the vault. */
function write(changes: Change[], device: string) {
  for (const c of changes) {
    vault = vault.filter((r) => r.kind !== c.kind || r.id !== c.id);
    vault.push({ kind: c.kind, id: c.id, v: { c: ++n, d: device }, ...(c.del ? { del: true as const } : { data: c.data }) });
  }
}
const asVault = () => new Map(vault.map((r) => [`${r.kind}/${r.id}`, r.del ? { del: true as const } : { data: r.data as Record<string, unknown> }]));
const fromOther = (rec: ChatRecord) => write(chatChanges(rec, "other", asVault()), "other");
const putKeys = () => puts.flat().map((c) => `${c.kind}/${c.id}${c.del ? " del" : ""}`);
const open = () => bridge.gate({ vaultId: "V1", spaces: ["pub"] });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chats-bridge-"));
  store = new ChatStore(dir);
  vault = [];
  puts = [];
  installed = [];
  dropped = [];
  pulls = [];
  timers = [];
  n = 0;
  away = false;
  held = new Map();
  bridge = make();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** A bridge over this test's fake vault and store; a second call is the host started again. */
function make() {
  return createChatsSync({
    sync: {
      records: async (kinds) => ({ vaultId: "V1", self: "me", records: overlaid().filter((r) => kinds.includes(r.kind)) }),
      put: async (changes) => {
        puts.push(changes);
        if (!away) return write(changes, "me");
        for (const c of changes) held.set(`${c.kind}/${c.id}`, c);
      },
    },
    store,
    chats: {
      install: async (rec) => {
        installed.push(rec);
        await store.write(rec);
      },
      dropRemote: async (id) => {
        dropped.push(id);
        await store.remove(id);
      },
    },
    deviceName: async (id) => (id === "other" ? "MacBook de Léa" : null),
    installed: (ids) => void pulls.push(ids),
    now: () => NOW,
    setTimer: ((f: () => void) => timers.push(f)) as unknown as typeof setTimeout,
    hiddenFile: join(dir, "hidden.ids"),
    deletesFile: join(dir, "deletes.ids"),
  });
}

/** Waits for the bridge's queued steps: an empty arrival is a no-op step behind them. */
const settled = () => bridge.arrived([]);
/** Fires the batch window's timer, then waits for the put it starts. */
async function tick() {
  for (const f of timers.splice(0)) f();
  await settled();
}

it("nothing goes out or comes in before the gate opens", async () => {
  await store.write(chat("mine", [msg("a")]));
  fromOther(chat("theirs", [msg("b")]));
  bridge.saved(chat("mine", [msg("a")]), true);
  await bridge.arrived(vault);
  await bridge.refresh();
  await bridge.gate({ vaultId: null, spaces: ["pub"] });
  await bridge.gate({ vaultId: "V2", spaces: ["pub"] });
  expect(puts).toEqual([]);
  expect(installed).toEqual([]);
  await open();
  expect(installed.map((r) => r.id)).toEqual(["theirs"]);
  expect(putKeys()).toEqual(expect.arrayContaining(["chat/mine", "chat-item/mine:me:a"]));
});

it("a private space's conversation never reaches the vault", async () => {
  await store.write(chat("secret", [msg("a")], { spaceId: "priv" }));
  await open();
  bridge.saved(chat("secret", [msg("a"), msg("b")], { spaceId: "priv" }), true);
  await tick();
  expect(puts).toEqual([]);
});

it("saves in one window make one put; a turn's end flushes at once", async () => {
  await open();
  bridge.saved(chat("c", [msg("a")]), false);
  bridge.saved(chat("c", [msg("a"), msg("b")]), false);
  await settled();
  expect(puts).toEqual([]);
  await tick();
  expect(puts).toHaveLength(1);
  expect(putKeys().sort()).toEqual(["chat-item/c:me:a", "chat-item/c:me:b", "chat/c"]);
  expect(CHATS_EVERY_MS).toBe(5000);
  bridge.saved(chat("c", [msg("a"), msg("b"), msg("x")]), true);
  await settled();
  expect(puts).toHaveLength(2);
  expect(puts[1]!.map((c) => c.id)).toContain("c:me:x");
});

it("remove cancels the pending put", async () => {
  await open();
  bridge.saved(chat("c", [msg("a")]), true);
  await settled();
  bridge.saved(chat("c", [msg("a"), msg("b")]), false);
  await bridge.removed("c");
  await tick();
  expect(puts.at(-1)!.every((c) => c.del)).toBe(true);
  expect(putKeys()).not.toContain("chat-item/c:me:b");
  expect(vault.find((r) => r.kind === "chat" && r.id === "c")?.del).toBe(true);
});

it("a delete is final: later items for that chat are ignored and never put", async () => {
  await open();
  fromOther(chat("c", [msg("a")]));
  await bridge.arrived(vault);
  write([{ kind: "chat", id: "c", del: true }, { kind: "chat-item", id: "c:other:a", del: true }], "other");
  await bridge.arrived(vault.filter((r) => r.del));
  expect(dropped).toEqual(["c"]);
  // A late item from a third device, and a local save from a turn that was still running.
  write([{ kind: "chat-item", id: "c:third:z", data: { order: "a", item: msg("z") } }], "third");
  const before = installed.length;
  await bridge.arrived(vault.filter((r) => r.id === "c:third:z"));
  bridge.saved(chat("c", [msg("a"), msg("late")]), true);
  await bridge.refresh();
  expect(installed.length).toBe(before);
  expect(puts).toEqual([]);
});

it("held until its space exists", async () => {
  await open();
  fromOther(chat("c", [msg("a")], { spaceId: "new" }));
  await bridge.arrived(vault);
  expect(installed).toEqual([]);
  await bridge.gate({ vaultId: "V1", spaces: ["pub", "new"] });
  expect(installed.map((r) => r.id)).toEqual(["c"]);
});

it("refresh installs, never deletes", async () => {
  await store.write(chat("local", [msg("a")]));
  fromOther(chat("remote", [msg("b")]));
  await open();
  await bridge.refresh();
  expect(await store.read("local")).not.toBeNull();
  expect(await store.read("remote")).not.toBeNull();
  expect(dropped).toEqual([]);
  expect(puts.flat().some((c) => c.del)).toBe(false);
  // Installed once: an unchanged vault installs nothing again.
  expect(installed.map((r) => r.id)).toEqual(["remote"]);
});

it("a conversation older than 30 days in the vault is not installed", async () => {
  fromOther(chat("old", [msg("a")], { updatedAt: NOW - 31 * DAY }));
  await open();
  expect(installed).toEqual([]);
});

it("swept conversations go out as tombstones", async () => {
  fromOther(chat("old", [msg("a")], { updatedAt: NOW - 31 * DAY }));
  bridge.swept(["old"]); // at start, before the gate: held
  expect(puts).toEqual([]);
  await open();
  expect(putKeys().sort()).toEqual(["chat-item/old:other:a del", "chat/old del"]);
  expect(installed).toEqual([]);
});

it("a swept conversation still live in the vault is installed, not deleted", async () => {
  fromOther(chat("c", [msg("a")], { updatedAt: NOW - 2 * DAY }));
  bridge.swept(["c"]); // this device was off for weeks: its own copy was old
  await open();
  expect(puts.flat().some((c) => c.del)).toBe(false);
  expect(installed.map((r) => r.id)).toEqual(["c"]);
  // Swept once the gate is open: the same.
  installed = [];
  fromOther(chat("c2", [msg("z")], { updatedAt: NOW - 2 * DAY }));
  await bridge.swept(["c2"]);
  expect(puts.flat().some((c) => c.del)).toBe(false);
  expect(installed.map((r) => r.id)).toEqual(["c2"]);
});

it("a malformed item from another device is skipped, the rest installs", async () => {
  await open();
  fromOther(chat("c", [msg("a"), msg("b")]));
  write([{ kind: "chat-item", id: "c:other:bad", data: { order: "a5", item: null } }, { kind: "chat-item", id: "c:other:odd", data: { order: "a6", item: { kind: "agent", id: "odd", text: 3 } } }], "other");
  await bridge.arrived(vault);
  expect(installed).toHaveLength(1);
  expect(installed[0]!.items.map((i) => i.id)).toEqual(["a", "b"]);
});

it("a bad header skips only that conversation", async () => {
  await open();
  fromOther(chat("bad", [msg("a")]));
  write([{ kind: "chat", id: "bad", data: { ...(vault.find((r) => r.id === "bad")!.data as object), engine: "evil" } }], "other");
  fromOther(chat("good", [msg("b")]));
  await bridge.arrived(vault);
  expect(installed.map((r) => r.id)).toEqual(["good"]);
});

it("a space made private tombstones its conversations, keeps the local copies", async () => {
  await store.write(chat("c", [msg("a")]));
  await open();
  expect(putKeys()).toContain("chat/c");
  await bridge.gate({ vaultId: "V1", spaces: [] });
  expect(vault.find((r) => r.kind === "chat" && r.id === "c")?.del).toBe(true);
  expect(vault.find((r) => r.id === "c:me:a")?.del).toBe(true);
  expect(await store.read("c")).not.toBeNull();
  expect(dropped).toEqual([]);
});

it("made public again, they go back out", async () => {
  await store.write(chat("c", [msg("a")]));
  await open();
  await bridge.gate({ vaultId: "V1", spaces: [] });
  puts = [];
  await open();
  expect(vault.find((r) => r.kind === "chat" && r.id === "c")?.del).toBeUndefined();
  expect(vault.find((r) => r.id === "c:me:a")?.data).toBeTruthy();
  // A later save goes out too: the tombstone written here is not final.
  bridge.saved(chat("c", [msg("a"), msg("b")]), true);
  await settled();
  expect(vault.find((r) => r.id === "c:me:b")?.data).toBeTruthy();
});

it("arrivals from another device carry its name as syncedFrom", async () => {
  await open();
  fromOther(chat("c", [msg("a")]));
  await bridge.arrived(vault);
  expect(installed).toHaveLength(1);
  expect(installed[0]!.syncedFrom).toBe("MacBook de Léa");
  expect(installed[0]!.items.map((i) => i.id)).toEqual(["a"]);
  expect(puts).toEqual([]); // an applied change never goes back out
});

it("a space made private while the folder is away keeps its local conversations", async () => {
  fromOther(chat("c", [msg("a")])); // the header's last writer is another device
  await open();
  expect(installed.map((r) => r.id)).toEqual(["c"]);
  away = true;
  await bridge.gate({ vaultId: "V1", spaces: [] });
  // The pending tombstone shows the other device's version: it must not read as a delete from there.
  await bridge.arrived(overlaid());
  await bridge.refresh();
  expect(dropped).toEqual([]);
  expect(await store.read("c")).not.toBeNull();
  expect(held.get("chat/c")?.del).toBe(true);
});

it("made public again while still away, they go back out once the folder returns", async () => {
  fromOther(chat("c", [msg("a")]));
  await open();
  away = true;
  await bridge.gate({ vaultId: "V1", spaces: [] });
  await settled();
  bridge = make(); // the host restarts meanwhile
  await bridge.gate({ vaultId: "V1", spaces: [] });
  await open();
  await bridge.arrived(overlaid());
  expect(dropped).toEqual([]);
  back();
  const head = vault.find((r) => r.kind === "chat" && r.id === "c");
  expect(head?.del).toBeUndefined();
  expect(head?.data).toBeTruthy();
  expect(vault.some((r) => r.kind === "chat-item" && r.id.endsWith(":a") && r.data)).toBe(true);
  expect(await store.read("c")).not.toBeNull();
});

it("a delete made before the link survives a host restart and reaches the vault once linked", async () => {
  fromOther(chat("c", [msg("a")]));
  await open();
  expect(installed.map((r) => r.id)).toEqual(["c"]);
  // The merge choice is pending again: not linked.
  await bridge.gate({ vaultId: null, spaces: ["pub"] });
  await store.remove("c");
  await bridge.removed("c");
  expect(puts).toEqual([]);
  bridge = make(); // the host restarts before the link
  await settled();
  expect(puts).toEqual([]);
  await open();
  expect(installed.map((r) => r.id)).toEqual(["c"]); // not installed again
  expect(await store.read("c")).toBeNull();
  expect(vault.find((r) => r.kind === "chat" && r.id === "c")?.del).toBe(true);
  expect(vault.find((r) => r.kind === "chat-item" && r.id === "c:other:a")?.del).toBe(true);
  // Put once: another restart sends nothing again.
  const n = puts.length;
  bridge = make();
  await open();
  expect(puts.length).toBe(n);
});

it("a pull that installs several conversations reports them once", async () => {
  for (const id of ["c1", "c2", "c3"]) fromOther(chat(id, [msg("a")]));
  await open();
  expect(installed).toHaveLength(3);
  expect(pulls).toEqual([["c1", "c2", "c3"]]);
  // Nothing new: nothing reported.
  await bridge.refresh();
  expect(pulls).toHaveLength(1);
  fromOther(chat("c2", [msg("a"), msg("b")]));
  await bridge.arrived(vault);
  expect(pulls).toEqual([["c1", "c2", "c3"], ["c2"]]);
});
