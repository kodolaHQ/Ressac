import { describe, expect, test } from "vitest";
import { CHAT_ITEM_MAX, chatChanges, chatFromRecords, chatTombstones, itemRecordId, parseItemRecordId } from "../../core/sync/chats";
import type { Change, Vault } from "../../core/sync/spaces";
import type { ChatRecord } from "../../core/agent/chat-store";
import type { ChatItem } from "../../shared/chat";

const msg = (id: string, text = id): ChatItem => ({ kind: "agent", id, text });
const chat = (items: ChatItem[], extra: Partial<ChatRecord> = {}): ChatRecord => ({
  id: "c1", title: "T", engine: "claude", profile: "p", mode: "browser", state: "ready", updatedAt: 1, messages: 0,
  windowId: "w", spaceId: "s", items, ...extra,
});
const apply = (vault: Vault, changes: Change[]): Vault => {
  for (const c of changes) vault.set(`${c.kind}/${c.id}`, c.del ? { del: true } : { data: c.data as Record<string, unknown> });
  return vault;
};
const orders = (cs: Change[]) => cs.filter((c) => c.kind === "chat-item").map((c) => (c.data as { order: string }).order);

describe("chat records", () => {
  test("a new conversation puts its header and every item, in order", () => {
    const cs = chatChanges(chat([msg("a"), msg("b"), msg("c")]), "dev-a", new Map());
    expect(cs).toHaveLength(4);
    const o = orders(cs);
    expect(o[0]! < o[1]! && o[1]! < o[2]!).toBe(true);
  });

  test("an unchanged conversation puts nothing", () => {
    const rec = chat([msg("a"), msg("b")]);
    const vault = apply(new Map(), chatChanges(rec, "dev-a", new Map()));
    expect(chatChanges(rec, "dev-a", vault)).toEqual([]);
  });

  test("a grown item puts only that item, keeping its order", () => {
    const vault = apply(new Map(), chatChanges(chat([msg("a"), msg("b")]), "dev-a", new Map()));
    const before = (vault.get("chat-item/c1:dev-a:b")!.data as { order: string }).order;
    const cs = chatChanges(chat([msg("a"), msg("b", "bigger")]), "dev-a", vault);
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ kind: "chat-item", id: "c1:dev-a:b", data: { order: before } });
  });

  test("another device's items are never put back", () => {
    const vault = apply(new Map(), chatChanges(chat([msg("a")]), "dev-b", new Map()));
    const cs = chatChanges(chat([msg("a", "edited")]), "dev-a", vault);
    expect(cs.some((c) => c.kind === "chat-item")).toBe(false);
  });

  test("concurrent appends sort the same everywhere", () => {
    const base = apply(new Map(), chatChanges(chat([msg("a")]), "dev-a", new Map()));
    const a = chatChanges(chat([msg("a"), msg("x")]), "dev-a", base).filter((c) => c.kind === "chat-item");
    const b = chatChanges(chat([msg("a"), msg("y")]), "dev-b", base).filter((c) => c.kind === "chat-item");
    const ids = (v: Vault) => chatFromRecords("c1", v, null, "dev-a")!.items.map((i) => i.id);
    const ab = apply(apply(new Map(base), a), b);
    const ba = apply(apply(new Map(base), b), a);
    expect(ids(ab)).toEqual(ids(ba));
    expect(ids(ab)).toHaveLength(3);
    expect(chatFromRecords("c1", ab, null, "dev-a")!.remote).toEqual(["y"]);
  });

  test("this device's own item keeps its local text over an older vault copy", () => {
    const vault = apply(new Map(), chatChanges(chat([msg("a", "short")]), "dev-a", new Map()));
    const local = chat([msg("a", "short and grown")]);
    expect(chatFromRecords("c1", vault, local, "dev-a")!.items).toEqual([msg("a", "short and grown")]);
  });

  test("another device's item updated in the vault replaces the local copy", () => {
    const vault = apply(new Map(), chatChanges(chat([msg("r", "new text")]), "dev-b", new Map()));
    const local = chat([msg("r", "old"), msg("mine")], { remote: ["r"] });
    expect(chatFromRecords("c1", vault, local, "dev-a")!.items).toEqual([msg("r", "new text"), msg("mine")]);
  });

  test("an own item tombstoned in the vault is not brought back", () => {
    const vault = apply(new Map(), chatChanges(chat([msg("a"), msg("b")]), "dev-a", new Map()));
    vault.set("chat-item/c1:dev-a:b", { del: true });
    expect(chatFromRecords("c1", vault, chat([msg("a"), msg("b")]), "dev-a")!.items.map((i) => i.id)).toEqual(["a"]);
  });

  test("a tombstoned header reads as null", () => {
    const vault = apply(new Map(), chatChanges(chat([msg("a")]), "dev-a", new Map()));
    const ts = chatTombstones("c1", vault);
    expect(ts).toHaveLength(2);
    expect(chatFromRecords("c1", apply(vault, ts), null, "dev-a")).toBeNull();
    expect(chatFromRecords("nope", vault, null, "dev-a")).toBeNull();
  });

  test("a deleted conversation is never put again", () => {
    const rec = chat([msg("a")]);
    const vault = apply(new Map(), chatChanges(rec, "dev-a", new Map()));
    apply(vault, chatTombstones("c1", vault));
    expect(chatChanges(rec, "dev-a", vault)).toEqual([]);
    const half = apply(new Map(), chatChanges(rec, "dev-a", new Map()));
    half.set("chat-item/c1:dev-a:a", { del: true });
    expect(chatChanges(rec, "dev-a", half).some((c) => c.kind === "chat-item")).toBe(false);
  });

  test("local-only fields survive a read; never in a record", () => {
    const rec = chat([msg("a")], { engineSessionId: "e", historyIds: ["h"], model: "m" });
    const cs = chatChanges(rec, "dev-a", new Map());
    for (const c of cs) for (const k of ["engineSessionId", "historyIds", "windowId", "state", "messages", "engineHistory", "model"]) expect(c.data).not.toHaveProperty(k);
    const vault = apply(new Map(), cs);
    expect(chatFromRecords("c1", vault, rec, "dev-a")).toMatchObject({ engineSessionId: "e", historyIds: ["h"], model: "m", windowId: "w" });
    expect(chatFromRecords("c1", vault, null, "dev-a")).toMatchObject({ windowId: null });
  });

  test("a too-long text is cut with the marker", () => {
    const cs = chatChanges(chat([msg("a", "x".repeat(70000))]), "dev-a", new Map());
    const text = ((cs[1]!.data as { item: { text: string } }).item.text);
    expect(text.length).toBeLessThanOrEqual(CHAT_ITEM_MAX + 40);
    expect(text.endsWith(" … [coupé à la synchronisation]")).toBe(true);
  });

  test("an item whose record id is too long is not put", () => {
    const cs = chatChanges(chat([msg("i".repeat(300))]), "dev-a", new Map());
    expect(cs.map((c) => c.kind)).toEqual(["chat"]);
  });

  test("another device's item with malformed pages or questions is skipped", () => {
    const vault: Vault = new Map([["chat/c1", { data: { spaceId: "s", title: "T", engine: "claude", profile: "p", mode: "browser", updatedAt: 1, device: "dev-b" } }]]);
    const items: unknown[] = [
      { kind: "user", id: "p-null", text: "x", pages: [null] },
      { kind: "user", id: "p-bad", text: "x", pages: [{ title: 3, url: "u" }] },
      { kind: "user", id: "p-ok", text: "x", pages: [{ title: "t", url: "u" }] },
      { kind: "question", id: "q-null", questions: [null] },
      { kind: "question", id: "q-noopt", questions: [{ question: "?", header: "h" }] },
      { kind: "question", id: "q-badopt", questions: [{ question: "?", header: "h", options: [null] }] },
      { kind: "question", id: "q-multi", questions: [{ question: "?", header: "h", options: [{ label: "a" }], multiSelect: "yes" }] },
      { kind: "question", id: "q-ok", questions: [{ question: "?", header: "h", options: [{ label: "a", description: "d" }], multiSelect: false }] },
    ];
    items.forEach((item, n) => vault.set(`chat-item/c1:dev-b:${(item as { id: string }).id}`, { data: { order: `a${n}`, item } }));
    expect(chatFromRecords("c1", vault, null, "dev-a")!.items.map((i) => i.id)).toEqual(["p-ok", "q-ok"]);
  });

  test("item record ids round-trip; a malformed id parses to null", () => {
    const id = itemRecordId("c-1", "dev-a", "item:1");
    expect(parseItemRecordId(id)).toEqual({ chatId: "c-1", writer: "dev-a", itemId: "item:1" });
    expect(parseItemRecordId("nonsense")).toBeNull();
  });
});
