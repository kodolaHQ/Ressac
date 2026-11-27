import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { click, pressKeys, typeText, waitUi } from "./ui";

// An idle discussion does not hold the machine (spec § 4): the fake machine (RESSAC_TEST_MACHINE_IDLE_MS) polls the host's
// machineBusy, runs beforePause (idle chat engines close) and logs `pause` once idle that long. The fake Claude (see
// agent-chat.e2e.ts) logs its argv and pid to fake-chat-claude.jsonl; « Bonjour » holds until fake-chat-go. Pausable
// (RESSAC_TEST_MACHINE_PAUSABLE): typing pre-warms only where the machine pauses.
const IDLE_MS = 3000;

let w: LaunchedRessac | undefined;
let m: Marionette;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const root = () => join(w!.dataDir, "workspace");
const read = (f: string) => (existsSync(join(root(), f)) ? readFileSync(join(root(), f), "utf8") : "");
const calls = (line: string) => read("fake-machine-calls.log").split("\n").filter((l) => l === line).length;
const pauses = () => calls("pause");
type Line = { argv?: string[]; pid?: number };
/** Each engine start: its argv and pid. */
const launches = (): Line[] => read("fake-chat-claude.jsonl").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line).filter((l) => l.argv);
const conversationOf = (l: Line) => {
  const i = l.argv!.findIndex((a) => a === "--session-id" || a === "--resume");
  return i >= 0 ? l.argv![i + 1] : undefined;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function launch(env: Record<string, string> = {}): Promise<void> {
  w = await launchRessac({ agentView: "chat", writer: "claude", env: { RESSAC_TEST_MACHINE: "running", RESSAC_TEST_MACHINE_PAUSABLE: "1", RESSAC_TEST_MACHINE_IDLE_MS: String(IDLE_MS), ...env } });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await click(m, '[data-testid="agent-button"]');
}
const waitAgent = <T>(body: string, args: unknown[] = [], ms = 20_000) => waitUi<T>(m, body, args, ms, "agent");
async function type(text: string): Promise<void> {
  await click(m, '[data-testid="chat-input"]', { frame: "agent" });
  await waitAgent("return doc.activeElement?.dataset.testid === 'chat-input'");
  await typeText(m, text);
}
async function send(text: string): Promise<void> {
  await type(text);
  await pressKeys(m, "Enter");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-input\"]')?.value === ''");
}
const answers = (text: string) => waitAgent<number>("return [...doc.querySelectorAll('[data-testid=\"chat-agent\"]')].filter((e) => e.textContent.includes(arguments[0])).length", [text]);
const answered = (text: string, count: number) =>
  waitAgent("return [...doc.querySelectorAll('[data-testid=\"chat-agent\"]')].filter((e) => e.textContent.includes(arguments[0])).length === arguments[1]", [text, count]);

/**
 * « salut » answered, then the pause that follows: the answering engine's process ended. Counted from before the send: an
 * idle pause may land any time after the answer, and an earlier one (the discussion open, unused) ended another engine.
 */
async function answeredThenPaused(): Promise<Line> {
  const n = pauses();
  await send("salut");
  await answered("Bien reçu.", 1);
  const engine = launches().at(-1)!;
  await expect.poll(() => pauses() > n && !alive(engine.pid!), { timeout: 15_000 }).toBe(true);
  return engine;
}

it("an answered discussion does not hold the machine: it pauses, the engine process ended, the next message resumes the same conversation", async () => {
  await launch();
  const engine = await answeredThenPaused();
  const before = launches().length;
  await send("encore");
  await answered("Bien reçu.", 2);
  const next = launches().slice(before);
  expect(next).toHaveLength(1);
  expect(next[0]!.argv).toEqual(expect.arrayContaining(["--resume", conversationOf(engine)!]));
});

it("a turn running holds it", async () => {
  await launch();
  await send("Bonjour");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-streaming\"]')?.textContent.includes('Bonjour,')");
  const n = pauses();
  // Must not happen: a pause while the turn is held. The window starts once the turn is seen running, and lasts two idle periods.
  await new Promise((r) => setTimeout(r, 2 * IDLE_MS));
  expect(pauses()).toBe(n);
  writeFileSync(join(root(), "fake-chat-go"), "");
  await waitAgent("return [...doc.querySelectorAll('[data-testid=\"chat-agent\"]')].some((e) => e.textContent.includes('Bonjour, Camille.'))");
  await expect.poll(pauses, { timeout: 15_000 }).toBe(n + 1);
});

it("typing pre-warms a paused discussion", async () => {
  await launch();
  const engine = await answeredThenPaused();
  const before = launches().length;
  await type("e");
  await expect.poll(() => launches().length, { timeout: 15_000 }).toBe(before + 1);
  expect(launches().at(-1)!.argv).toEqual(expect.arrayContaining(["--resume", conversationOf(engine)!]));
  expect(await answers("Bien reçu.")).toBe(1); // nothing sent yet
});

it("a message sent while a pause is on its way keeps its turn: the pause is cancelled", async () => {
  // The fake holds its first pause between the busy check and beforePause (`pausing`), until fake-machine-calls.log.go.
  await launch({ RESSAC_TEST_MACHINE_HOLD_PAUSE: "1" });
  await expect.poll(() => calls("pausing") === 1 && launches().length === 1, { timeout: 20_000 }).toBe(true);
  // To the live idle discussion: a prompt, no wake. « Bonjour » holds its turn (until fake-chat-go) across the release.
  await send("Bonjour");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-streaming\"]')?.textContent.includes('Bonjour,')");
  writeFileSync(join(root(), "fake-machine-calls.log.go"), "");
  await expect.poll(() => calls("pause cancelled"), { timeout: 15_000 }).toBe(1);
  expect(pauses()).toBe(0);
  writeFileSync(join(root(), "fake-chat-go"), "");
  await answered("Bonjour, Camille.", 1);
  expect(launches()).toHaveLength(1); // the same engine answered
});
