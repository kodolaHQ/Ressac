import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Action } from "../shared/api";
import { DEFAULT_AURA } from "../shared/aura";
import { DEFAULT_PROFILE } from "../shared/model";
import type { SyncRecord } from "../shared/sync";
import { between } from "../core/sync/order";
import { createSync, type Sync } from "../host/sync/engine";
import { newStore } from "../test/sync/harness";
import { dispatch, state, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, inUi, missingApi, pressKeys, typeText, waitUi } from "./ui";

// Agent conversations across devices: « Mac » is an engine in this test process that made the vault (as in
// sync-spaces.e2e.ts); the app joins it with the recovery words and runs the fake Claude of agent-chat.e2e.ts.

let w: LaunchedRessac | undefined;
let m: Marionette;
let other: Sync | undefined;
const temps: string[] = [];
afterEach(async () => {
  try {
    if (w) expect(await missingApi(m)).toEqual([]);
  } finally {
    other?.stop();
    other = undefined;
    await w?.close();
    w = undefined;
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  }
});

const tid = (id: string) => `[data-testid="${id}"]`;
const has = (sel: string, ms = 10_000) => waitUi(m, "return !!doc.querySelector(arguments[0])", [sel], ms);
const shows = (sel: string, wanted: string, ms = 10_000) =>
  waitUi(m, "return doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ').includes(arguments[1])", [sel, wanted], ms);
const fill = (sel: string, value: string) =>
  inUi(m, "const el = doc.querySelector(arguments[0]); el.focus(); el.value = arguments[1]; el.dispatchEvent(new ui.Event('input', { bubbles: true }));", [sel, value]);
const waitAgent = <T>(body: string, args: unknown[] = [], ms = 20_000) => waitUi<T>(m, body, args, ms, "agent");

const SPACE = "s-travail", CHAT = "c-mac";
let got: SyncRecord[] = [];
let macId = "";

/** « Mac » makes a vault with « Travail » and, unless `chat` is false, a conversation of its own in it; its recovery words. */
async function macVault(o: { chat?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ressac-sync-chats-"));
  temps.push(root);
  const folder = join(root, "cloud");
  mkdirSync(folder);
  got = [];
  other = createSync({ dataDir: join(root, "mac"), appVersion: "1.0.0", key: newStore(), apply: (r) => got.push(...r), pollMs: 500, device: { name: "Mac", platform: "darwin" } });
  await other.enable(folder);
  const records = await other.records(["chat"]);
  if (!records || records === "unready") throw new Error("the new vault is not readable");
  macId = records.self;
  const first = between(null, null);
  await other.put([
    { kind: "space", id: SPACE, data: { name: "Travail", icon: "💼", aura: DEFAULT_AURA, profile: DEFAULT_PROFILE, order: first } },
    ...(o.chat === false
      ? []
      : [
          // A turn over ten minutes ago: « Démarrée », not « En cours ».
          { kind: "chat", id: CHAT, data: { spaceId: SPACE, title: "Sur le Mac", engine: "claude", profile: "claude", mode: "browser", updatedAt: Date.now() - 10 * 60_000, device: macId } },
          { kind: "chat-item", id: `${CHAT}:${macId}:u1`, data: { order: first, item: { kind: "user", id: "u1", text: "Salut du Mac" } } },
          { kind: "chat-item", id: `${CHAT}:${macId}:a1`, data: { order: between(first, null), item: { kind: "agent", id: "a1", text: "Réponse sur le Mac" } } },
        ]),
  ]);
  await other.scan();
  const words = await other.createRecovery();
  await other.start();
  return { root, folder, words };
}

async function launch(root: string, folder: string) {
  w = await launchRessac({ agentView: "chat", writer: "claude", env: { RESSAC_TEST_REAUTH: "pass", RESSAC_TEST_SYNC_PICK: folder, RESSAC_TEST_KEYCHAIN: join(root, "keychain") } });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await waitUi(m, "return !!doc.querySelector('[data-testid=\"sidebar\"]')");
}

/** Réglages › Synchronisation › the folder › « Clé de secours » (as in sync-spaces.e2e.ts); in once « Travail » is here. */
async function joinWithWords(words: string[], o: { merge?: boolean } = {}) {
  await click(m, tid("settings-button"));
  await has(tid("settings-page"));
  await click(m, tid("settings-nav-sync"));
  await click(m, tid("sync-join-pick"));
  await click(m, tid("sync-recover-open"));
  await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 24", [tid("sync-recover-word")]);
  await fill(tid("sync-recover-word"), words.join(" "));
  await click(m, tid("sync-recover"));
  await shows(`${tid("sync-device")}[data-self="true"]`, "Clé de secours, non confirmé", 30_000);
  if (o.merge) {
    await has(tid("sync-spaces-dialog"), 60_000);
    await click(m, tid("sync-spaces-merge"));
    await waitUi(m, "return !doc.querySelector(arguments[0])", [tid("sync-spaces-dialog")], 30_000);
  }
  await shows(tid("space-title"), "Travail", 60_000);
}

const windowId = async () => (await state(m)).windows[0]!.id;
type Line = { type?: string; message?: { content: string | { text?: string }[] } };
/** The user texts the fake Claude received. */
const said = (): string[] => {
  const f = join(w!.dataDir, "workspace", "fake-chat-claude.jsonl");
  if (!existsSync(f)) return [];
  const lines = readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line);
  return lines.flatMap((l) => (l.type === "user" && l.message ? [typeof l.message.content === "string" ? l.message.content : l.message.content.map((b) => b.text ?? "").join("")] : []));
};

async function openPanel() {
  await click(m, tid("agent-button"));
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-mode-chip\"]')");
}
async function send(text: string) {
  await click(m, tid("chat-input"), { frame: "agent" });
  await waitAgent("return doc.activeElement?.dataset.testid === 'chat-input'");
  await typeText(m, text);
  await waitAgent("return doc.querySelector('[data-testid=\"chat-send\"]')?.disabled === false");
  await pressKeys(m, "Enter");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-input\"]')?.value === ''");
}
const agentSays = (text: string) => waitAgent("return [...doc.querySelectorAll('[data-testid=\"chat-agent\"]')].some((e) => e.textContent.includes(arguments[0]))", [text]);
/** The chat list shows a row with `title` (it reads again when a conversation comes from another device). */
async function listShows(title: string) {
  await click(m, tid("chat-picker"), { frame: "agent" });
  await waitAgent("return [...doc.querySelectorAll('[data-testid=\"chat-row\"]')].some((e) => e.textContent.includes(arguments[0]))", [title], 60_000);
}
/** « Mac » has received a live record of this kind that `ok` accepts. */
const macGot = (kind: string, ok: (r: SyncRecord, data: Record<string, unknown>) => boolean) =>
  expect.poll(() => got.some((r) => r.kind === kind && !r.del && !!r.data && ok(r, r.data as Record<string, unknown>)), { timeout: 60_000 }).toBe(true);

describe("sync: agent conversations", () => {
  it("a conversation from the other device shows, then « Reprendre ici » sends its transcript and the new turn reaches the vault", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await openPanel();
    await listShows("Sur le Mac");
    await click(m, tid("chat-row"), { frame: "agent", text: "Sur le Mac" });
    // Read-only here: the Mac's bubbles, the banner in place of the composer.
    await waitAgent("return doc.querySelector('[data-testid=\"chat-elsewhere\"]')?.textContent.includes('Démarrée sur Mac')");
    // The composer fades out (it was there for the conversation the panel opened with).
    await waitAgent("return !doc.querySelector('[data-testid=\"chat-input\"]')");
    await agentSays("Réponse sur le Mac");

    await click(m, tid("chat-resume"), { frame: "agent" });
    await waitAgent("return !doc.querySelector('[data-testid=\"chat-elsewhere\"]') && !!doc.querySelector('[data-testid=\"chat-input\"]')");
    await send("et ensuite ?");
    await agentSays("Bien reçu.");
    // The engine here got the conversation so far ahead of the message, once; the bubble shows only the user's words.
    await expect.poll(said, { timeout: 20_000 }).toContainEqual("Conversation reprise depuis Mac :\nVous : Salut du Mac\nAgent : Réponse sur le Mac\n\net ensuite ?");
    await waitAgent("return [...doc.querySelectorAll('[data-testid=\"chat-user\"]')].some((e) => e.textContent.trim() === 'et ensuite ?')");
    // The new turn is in the same conversation on the Mac: this device's message (its words as the bubble) and the answer.
    await macGot("chat-item", (r, d) => r.id.startsWith(`${CHAT}:`) && !r.id.includes(macId) && (d.item as { display?: string }).display === "et ensuite ?");
    await macGot("chat-item", (r, d) => r.id.startsWith(`${CHAT}:`) && (d.item as { text?: string }).text === "Bien reçu.");

    // Words being written here when the Mac carries on: the banner comes back, and so do the words after « Reprendre ici ».
    await click(m, tid("chat-input"), { frame: "agent" });
    await waitAgent("return doc.activeElement?.dataset.testid === 'chat-input'");
    await typeText(m, "brouillon");
    await waitAgent("return doc.querySelector('[data-testid=\"chat-input\"]')?.value === 'brouillon'");
    const now = await other!.records(["chat-item"]);
    if (!now || now === "unready") throw new Error("the vault is not readable");
    const last = now.records.map((r) => String((r.data as { order?: unknown } | undefined)?.order ?? "")).sort().at(-1)!;
    await other!.put([
      { kind: "chat", id: CHAT, data: { spaceId: SPACE, title: "Sur le Mac", engine: "claude", profile: "claude", mode: "browser", updatedAt: Date.now() - 10 * 60_000, device: macId } },
      { kind: "chat-item", id: `${CHAT}:${macId}:a2`, data: { order: between(last, null), item: { kind: "agent", id: "a2", text: "Suite sur le Mac" } } },
    ]);
    await waitAgent("return doc.querySelector('[data-testid=\"chat-elsewhere\"]')?.textContent.includes('Démarrée sur Mac')", [], 60_000);
    await agentSays("Suite sur le Mac");
    await click(m, tid("chat-resume"), { frame: "agent" });
    await waitAgent("return doc.querySelector('[data-testid=\"chat-input\"]')?.value === 'brouillon'");
  });

  it("a conversation deleted on the other device disappears here", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    await joinWithWords(words);
    await openPanel();
    await listShows("Sur le Mac");
    const file = join(w!.dataDir, "chats", `${CHAT}.json`);
    expect(existsSync(file)).toBe(true);
    await other!.put([
      { kind: "chat", id: CHAT, del: true },
      { kind: "chat-item", id: `${CHAT}:${macId}:u1`, del: true },
      { kind: "chat-item", id: `${CHAT}:${macId}:a1`, del: true },
    ]);
    await waitAgent("return ![...doc.querySelectorAll('[data-testid=\"chat-row\"]')].some((e) => e.textContent.includes('Sur le Mac'))", [], 60_000);
    await expect.poll(() => existsSync(file), { timeout: 20_000 }).toBe(false);
  });

  it("Fusionner into the other's space of the same name: its conversation and history follow, and the conversation syncs", { timeout: 240_000 }, async () => {
    const server = await startServer();
    try {
      const { root, folder, words } = await macVault({ chat: false });
      await launch(root, folder);
      const s = await dispatch(m, { type: "createSpace", name: "Travail", icon: "💼", private: false, profile: DEFAULT_PROFILE, windowId: await windowId() } as Action);
      const mine = s.spaces.findLast((x) => x.name === "Travail")!.id;
      const url = `${server.url}/a.html`;
      await dispatch(m, { type: "openTab", windowId: await windowId(), url });
      const visits = () => inUi<{ url: string; spaceId: string }[]>(m, "return (await ui.ressac.history.recent()).map((v) => ({ url: v.url, spaceId: v.spaceId }))");
      await expect.poll(visits, { timeout: 30_000 }).toContainEqual({ url, spaceId: mine });
      await openPanel();
      await send("avant la fusion");
      await agentSays("Bien reçu.");

      await joinWithWords(words, { merge: true });
      await expect.poll(async () => (await state(m)).spaces.filter((x) => !x.private && x.name === "Travail").map((x) => x.id), { timeout: 30_000 }).toEqual([SPACE]);
      // The conversation goes to the Mac under the vault's space, and is listed in it here.
      await macGot("chat", (_r, d) => d.spaceId === SPACE);
      await macGot("chat-item", (_r, d) => (d.item as { text?: string }).text === "avant la fusion");
      await listShows("avant la fusion");
      await expect.poll(visits, { timeout: 30_000 }).toContainEqual({ url, spaceId: SPACE });
      expect((await visits()).filter((v) => v.spaceId === mine)).toEqual([]);
      expect(got.filter((r) => r.kind === "chat" && (r.data as { spaceId?: unknown } | undefined)?.spaceId === mine)).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("an untouched device's conversation follows its tabs into the other's first space and syncs", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault({ chat: false });
    await launch(root, folder);
    const fresh = (await state(m)).spaces[0]!.id;
    await openPanel();
    await send("avant le lien");
    await agentSays("Bien reçu.");
    await joinWithWords(words); // no question: the vault's spaces replace the fresh one
    await macGot("chat", (_r, d) => d.spaceId === SPACE);
    await macGot("chat-item", (_r, d) => (d.item as { text?: string }).text === "avant le lien");
    await listShows("avant le lien");
    expect(got.filter((r) => r.kind === "chat" && (r.data as { spaceId?: unknown } | undefined)?.spaceId === fresh)).toEqual([]);
  });

  it("a conversation of a private space never reaches the vault", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault({ chat: false });
    await launch(root, folder);
    await joinWithWords(words);
    const s = await dispatch(m, { type: "createSpace", name: "Secret", icon: "🔒", private: true, profile: DEFAULT_PROFILE, windowId: await windowId() } as Action);
    const secret = s.spaces.findLast((x) => x.name === "Secret")!.id;
    await openPanel();
    await send("message secret");
    await agentSays("Bien reçu.");
    // Then a conversation in « Travail »: once the Mac has it, the private one had every chance to go (a turn's end puts at once).
    await dispatch(m, { type: "activateSpace", id: SPACE, windowId: await windowId() } as Action);
    await click(m, tid("chat-new"), { frame: "agent" });
    await waitAgent("return !doc.querySelector('[data-testid=\"chat-user\"]')");
    await send("message public");
    await agentSays("Bien reçu.");
    await macGot("chat", (_r, d) => d.spaceId === SPACE);
    await macGot("chat-item", (_r, d) => (d.item as { text?: string }).text === "message public");
    expect(got.filter((r) => r.data && ((r.data as { spaceId?: unknown }).spaceId === secret || JSON.stringify(r.data).includes("message secret")))).toEqual([]);
  });
});
