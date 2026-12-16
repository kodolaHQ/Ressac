// The real agent through the panel's « Discussion » view, the one users have by default (session.ts `ask` drives the terminal).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inUi, pressKeys, waitUi, click } from "../e2e/ui.ts";
import { claudeStatus, limactl, limaEnv } from "./machine.ts";
import { VM_HOME, type Session } from "./session.ts";
import { claudeSignedOut, Unverified } from "./util.ts";

export const inPanel = <T>(s: Session, body: string, args: unknown[] = []) => inUi<T>(s.m, body, args, "agent");
export const waitPanel = <T>(s: Session, body: string, args: unknown[] = [], ms = 20_000) => waitUi<T>(s.m, body, args, ms, "agent");

/** The machine took over the workshop: its hand-over cuts a discussion opened before it (session.ts ask). */
export async function waitMachine(ms = 15 * 60_000): Promise<void> {
  for (const end = Date.now() + ms; !fs.existsSync(path.join(VM_HOME, "logins-copied")); await new Promise((r) => setTimeout(r, 1000)))
    if (Date.now() > end) throw new Error("the quality machine never took over the workshop");
  // The panel shows its login card only once it asked the engine: a journey sending before that waits on a turn that never starts.
  // Claude Code's own answer says it first (unreadable while the workshop starts: asked again, then left to the journey).
  for (const end = Date.now() + 2 * 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 2000))) {
    const status = claudeStatus();
    if (claudeSignedOut(status)) throw new Unverified("agent non connecté à Claude");
    if (status.trim().startsWith("{")) return;
  }
}

/** The machine stopped, as after an idle pause: what comes next must start it again. */
export function stopMachine(): void {
  const lima = (...args: string[]) => spawnSync(limactl(), args, { env: { ...process.env, ...limaEnv() }, encoding: "utf8", timeout: 60_000 });
  lima("stop", "-f", "ressac");
  const status = lima("list", "--format", "{{.Status}}", "ressac").stdout.trim();
  if (status !== "Stopped") throw new Error(`la machine ne s'arrête pas (état : ${status || "inconnu"})`);
}

/** Accepts the card on screen, if any. An address on one of `hosts` only (none given: any); another one is refused. */
export const acceptCard = (s: Session, hosts?: RegExp) =>
  inUi(
    s.m,
    `const card = doc.querySelector('[data-testid="permission-request"], [data-testid="address-request"]');
     const url = card?.querySelector('[data-testid="address-request-url"]')?.textContent;
     const refused = url && arguments[0] && !new RegExp(arguments[0]).test(URL.parse(url)?.hostname ?? "");
     card?.querySelector(refused ? "button[data-main]" : "button.allow")?.click();`,
    [hosts?.source ?? ""],
  );

/** The panel open on a discussion that takes a message. The first time, its machine starts and may install Claude Code. */
export async function openChat(s: Session, ms = 15 * 60_000): Promise<void> {
  await waitMachine(ms);
  if (await s.m.execute<boolean>("return document.getElementById('ressac-agent').hidden")) await pressKeys(s.m, "Meta+j");
  const got = await waitPanel<string>(
    s,
    `if (doc.querySelector('[data-testid="chat-login"]')) return "login";
     if (doc.querySelector('[data-testid="chat-open-retry"]')) return "error";
     return doc.querySelector('[data-testid="chat-mode-chip"]') && doc.querySelector('[data-testid="chat-input"]') ? "ready" : null;`,
    [],
    ms,
  ).catch(async () => {
    throw new Error(`la discussion ne s'ouvre pas ; le panneau : ${await panelText(s)}`);
  });
  if (got === "login") throw new Unverified("agent non connecté à Claude");
  if (got === "error") throw new Error(`l'agent n'a pas démarré ; le panneau : ${await panelText(s)}`);
}

export const panelText = (s: Session) => inPanel<string>(s, "return doc.body.innerText.replace(/\\s+/g, ' ').slice(0, 1500)");

/** Types in the composer as one input (the test keyboard has no accents), without sending. */
export async function compose(s: Session, text: string): Promise<void> {
  await click(s.m, '[data-testid="chat-input"]', { frame: "agent" });
  await inPanel(
    s,
    `const box = doc.querySelector('[data-testid="chat-input"]');
     box.value = arguments[0];
     box.setSelectionRange(box.value.length, box.value.length);
     box.dispatchEvent(new doc.defaultView.InputEvent("input", { bubbles: true, data: arguments[0], inputType: "insertText" }));
     return true;`,
    [text],
  );
}

/** A turn's bound. */
const TURN_MS = 6 * 60_000;

const answers = (s: Session) => inPanel<string[]>(s, `return [...doc.querySelectorAll('[data-testid="chat-agent"]')].map((e) => e.innerText.trim())`);

/** Sends `text` (`keep`: after what the composer holds, a cited page) and returns what the agent said until its turn ended. */
export async function say(s: Session, text: string, o: { ms?: number; keep?: boolean; meanwhile?: () => Promise<void> } = {}): Promise<string> {
  const before = (await answers(s)).length;
  await compose(s, o.keep ? (await inPanel<string>(s, `return doc.querySelector('[data-testid="chat-input"]').value`)) + text : text);
  await waitPanel(s, `return doc.querySelector('[data-testid="chat-send"]')?.disabled === false`);
  await click(s.m, '[data-testid="chat-send"]', { frame: "agent" });
  // A message sent while the agent still prepares waits for it (« Un message attend le démarrage de l'agent »): minutes on a new machine.
  await waitPanel(s, `return !!doc.querySelector('[data-testid="chat-stop"]')`, [], 10 * 60_000);
  const ms = o.ms ?? TURN_MS;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(`l'agent n'a pas fini en ${Math.round(ms / 60_000)} min`)), ms);
  });
  try {
    await Promise.race([o.meanwhile?.(), late]);
    return await ended(s, before, ms);
  } catch (e) {
    // It spends the owner's subscription until it stops.
    await inPanel(s, `doc.querySelector('[data-testid="chat-stop"]')?.click()`).catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** The answer of a question sent some other way (⌘T): waits for it to come, then for the turn's end. */
export async function finished(s: Session, before: number, ms: number): Promise<string> {
  await waitPanel(s, `return doc.querySelectorAll('[data-testid="chat-agent"]').length > arguments[0]`, [before], ms);
  return ended(s, before, ms);
}

async function ended(s: Session, before: number, ms: number): Promise<string> {
  await waitPanel(s, `return !doc.querySelector('[data-testid="chat-stop"]') && !doc.querySelector('[data-testid="chat-streaming"]')`, [], ms).catch(async () => {
    throw new Error(`l'agent n'a pas fini ; le panneau : ${await panelText(s)}`);
  });
  const error = await inPanel<string>(s, `return doc.querySelector('[data-testid="chat-turn-error"]')?.innerText ?? ""`);
  if (error) throw new Error(`l'agent dit : ${error}`);
  const said = (await answers(s)).slice(before).join("\n");
  if (/Please run \/login|Login expired|Not logged in/i.test(said)) throw new Unverified("agent non connecté à Claude (connexion expirée)");
  return said;
}
