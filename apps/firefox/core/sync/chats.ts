// Agent conversations as sync records: one header per chat and one record per item, with an order key. Pure: the chrome bridge does the I/O.
import type { ChatRecord } from "../agent/chat-store";
import type { ChatItem } from "../../shared/chat";
import { between, byOrder } from "./order";
import type { Change, Vault } from "./spaces";

export const CHAT_KINDS = ["chat", "chat-item"] as const;
export const CHAT_ITEM_MAX = 64 * 1024;
const CUT = " … [coupé à la synchronisation]";
/** The engine's schema caps a record id. */
const ID_MAX = 256;

export const itemRecordId = (chatId: string, writer: string, itemId: string): string => `${chatId}:${writer}:${itemId}`;

export function parseItemRecordId(id: string): { chatId: string; writer: string; itemId: string } | null {
  const m = /^([\w-]+):([^:]+):(.+)$/.exec(id);
  return m ? { chatId: m[1]!, writer: m[2]!, itemId: m[3]! } : null;
}

const cut = (s: string): string => (s.length > CHAT_ITEM_MAX ? s.slice(0, CHAT_ITEM_MAX) + CUT : s);

function forSync(item: ChatItem): ChatItem {
  const out = { ...item } as Record<string, unknown>;
  if (typeof out.text === "string") out.text = cut(out.text);
  if (item.kind === "user" && typeof out.display === "string") out.display = cut(out.display);
  return out as ChatItem;
}

/** JSON with sorted keys, so a vault round trip does not look like a change. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

type Stored = { key: string; id: string; writer: string; itemId: string; order: string; item: ChatItem };

/** The live item records of a chat, in no particular order. */
function storedItems(chatId: string, vault: Vault): Stored[] {
  const out: Stored[] = [];
  for (const [key, r] of vault) {
    if (r.del || !r.data || !key.startsWith("chat-item/")) continue;
    const id = key.slice("chat-item/".length);
    const p = parseItemRecordId(id);
    if (!p || p.chatId !== chatId || typeof r.data.order !== "string") continue;
    out.push({ key, id, writer: p.writer, itemId: p.itemId, order: r.data.order, item: r.data.item as ChatItem });
  }
  return out;
}

export function chatChanges(rec: ChatRecord, writer: string, vault: Vault): Change[] {
  const changes: Change[] = [];
  const head = { spaceId: rec.spaceId, title: rec.title, engine: rec.engine, profile: rec.profile, mode: rec.mode, updatedAt: rec.updatedAt };
  const old = vault.get(`chat/${rec.id}`);
  if (old?.del) return []; // a tombstone is final: the chat was deleted somewhere
  if ( !old?.data || canon(head) !== canon({ ...old.data, device: undefined })) {
    changes.push({ kind: "chat", id: rec.id, data: { ...head, device: writer } });
  }
  const known = storedItems(rec.id, vault);
  const byItem = new Map(known.map((s) => [s.itemId, s]));
  const gone = new Set<string>();
  for (const [key, r] of vault) {
    const p = r.del && key.startsWith("chat-item/") ? parseItemRecordId(key.slice("chat-item/".length)) : null;
    if (p?.chatId === rec.id) gone.add(p.itemId);
  }
  let last = known.reduce<string | null>((m, s) => (m === null || s.order > m ? s.order : m), null);
  for (const raw of rec.items) {
    const item = forSync(raw);
    const have = byItem.get(item.id);
    if (have) {
      if (have.writer === writer && canon(have.item) !== canon(item)) {
        changes.push({ kind: "chat-item", id: have.id, data: { order: have.order, item } });
      }
      continue;
    }
    if (gone.has(item.id)) continue;
    const id = itemRecordId(rec.id, writer, item.id);
    if (id.length > ID_MAX) continue;
    last = between(last, null);
    changes.push({ kind: "chat-item", id, data: { order: last, item } });
  }
  return changes;
}

export function chatTombstones(chatId: string, vault: Vault): Change[] {
  const out: Change[] = [];
  const head = vault.get(`chat/${chatId}`);
  if (head && !head.del) out.push({ kind: "chat", id: chatId, del: true });
  for (const s of storedItems(chatId, vault)) out.push({ kind: "chat-item", id: s.id, del: true });
  return out;
}

const ENGINES = new Set(["claude", "codex", "own"]);
const MODES = new Set(["browser", "workshop"]);
const TOOL_STATUS = new Set(["pending", "in_progress", "completed", "failed"]);
const isStr = (v: unknown): v is string => typeof v === "string";
const optStr = (v: unknown) => v === undefined || isStr(v);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
// The thread reads these fields as they are: one missing would blank the whole conversation.
const validPage = (p: unknown) => isObj(p) && isStr(p.title) && isStr(p.url);
const validQuestion = (q: unknown) =>
  isObj(q) && isStr(q.question) && isStr(q.header) && (q.multiSelect === undefined || typeof q.multiSelect === "boolean") &&
  Array.isArray(q.options) && q.options.every((o) => isObj(o) && isStr(o.label) && optStr(o.description));

/** Another device's item, checked before it is installed: null when its shape is not one this version shows. */
function validItem(v: unknown): ChatItem | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const i = v as Record<string, unknown>;
  if (!isStr(i.id)) return null;
  const ok =
    i.kind === "user" ? isStr(i.text) && optStr(i.display) && (i.pages === undefined || (Array.isArray(i.pages) && i.pages.every(validPage)))
    : i.kind === "agent" || i.kind === "notice" ? isStr(i.text)
    : i.kind === "tool" ? isStr(i.title) && isStr(i.toolKind) && TOOL_STATUS.has(i.status as string) && optStr(i.tab)
    : i.kind === "question" ? Array.isArray(i.questions) && i.questions.every(validQuestion)
    : false;
  return ok ? forSync(i as ChatItem) : null;
}

export function chatFromRecords(chatId: string, vault: Vault, local: ChatRecord | null, self: string): ChatRecord | null {
  const h = vault.get(`chat/${chatId}`);
  if (!h || h.del || !h.data) return null;
  const d = h.data;
  if (!ENGINES.has(d.engine as string) || !MODES.has(d.mode as string)) return null;
  const stored = storedItems(chatId, vault)
    .map((s) => ({ ...s, item: validItem(s.item) }))
    .filter((s): s is Stored => s.item !== null)
    .sort(byOrder);
  const items = stored.map((s) => s.item);
  const rec: ChatRecord = {
    id: chatId,
    title: String(d.title ?? ""),
    engine: d.engine as ChatRecord["engine"],
    profile: String(d.profile ?? ""),
    mode: d.mode as ChatRecord["mode"],
    updatedAt: Number(d.updatedAt ?? 0),
    spaceId: String(d.spaceId ?? ""),
    state: local?.state ?? "paused",
    messages: items.filter((i) => i.kind === "user" || i.kind === "agent").length,
    windowId: local?.windowId ?? null,
    items,
  };
  if (local?.engineSessionId !== undefined) rec.engineSessionId = local.engineSessionId;
  if (local?.historyIds !== undefined) rec.historyIds = local.historyIds;
  if (local?.model !== undefined) rec.model = local.model;
  if (local?.engineHistory) rec.engineHistory = true;
  const remote = stored.filter((s) => s.writer !== self).map((s) => s.itemId);
  if (remote.length) rec.remote = remote;
  const gone = new Set<string>();
  for (const [key, r] of vault) {
    const p = r.del && key.startsWith("chat-item/") ? parseItemRecordId(key.slice("chat-item/".length)) : null;
    if (p?.chatId === chatId) gone.add(p.itemId);
  }
  return withLocal(rec, local, gone);
}

/**
 * This device is the only writer of its own items: the local copy of one wins (it may not be put yet), and one the vault
 * lacks (its put still batched) stays, after the vault's, unless tombstoned there. Another device's items: the vault's copy.
 */
export function withLocal(rec: ChatRecord, local: ChatRecord | null, gone: Set<string> = new Set()): ChatRecord {
  if (!local) return rec;
  const theirs = new Set(rec.remote);
  const wasTheirs = new Set(local.remote);
  const own = new Map(local.items.filter((i) => !wasTheirs.has(i.id) && !theirs.has(i.id)).map((i) => [i.id, i]));
  const items = rec.items.map((i) => (theirs.has(i.id) ? i : (own.get(i.id) ?? i)));
  const have = new Set(items.map((i) => i.id));
  for (const i of own.values()) if (!have.has(i.id) && !gone.has(i.id)) items.push(i);
  return { ...rec, items, messages: items.filter((i) => i.kind === "user" || i.kind === "agent").length };
}
