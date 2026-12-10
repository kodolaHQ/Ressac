// The real agent through the panel's « Discussion » view, the one users have by default (session.ts `ask` drives the terminal).
import fs from "node:fs";
import path from "node:path";
import { inUi, pressKeys, waitUi, click } from "../e2e/ui.ts";
import { VM_HOME, type Session } from "./session.ts";
import { Unverified } from "./util.ts";

export const inPanel = <T>(s: Session, body: string, args: unknown[] = []) => inUi<T>(s.m, body, args, "agent");
export const waitPanel = <T>(s: Session, body: string, args: unknown[] = [], ms = 20_000) => waitUi<T>(s.m, body, args, ms, "agent");

/** The panel open on a discussion that takes a message. The first time, its machine starts and may install Claude Code. */
export async function openChat(s: Session, ms = 15 * 60_000): Promise<void> {
  // The workshop's hand-over cuts a discussion opened before it (session.ts ask).
  for (const end = Date.now() + ms; !fs.existsSync(path.join(VM_HOME, "logins-copied")); await new Promise((r) => setTimeout(r, 1000)))
    if (Date.now() > end) throw new Error("the quality machine never took over the workshop");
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

const answers = (s: Session) => inPanel<string[]>(s, `return [...doc.querySelectorAll('[data-testid="chat-agent"]')].map((e) => e.innerText.trim())`);

/** Sends `text` and returns what the agent said until its turn ended. */
export async function say(s: Session, text: string, o: { ms?: number; meanwhile?: () => Promise<void> } = {}): Promise<string> {
  const before = (await answers(s)).length;
  await compose(s, text);
  await waitPanel(s, `return doc.querySelector('[data-testid="chat-send"]')?.disabled === false`);
  await click(s.m, '[data-testid="chat-send"]', { frame: "agent" });
  await waitPanel(s, `return !!doc.querySelector('[data-testid="chat-stop"]')`);
  await o.meanwhile?.();
  return ended(s, before, o.ms);
}

async function ended(s: Session, before: number, ms = 6 * 60_000): Promise<string> {
  await waitPanel(s, `return !doc.querySelector('[data-testid="chat-stop"]') && !doc.querySelector('[data-testid="chat-streaming"]')`, [], ms).catch(async () => {
    throw new Error(`l'agent n'a pas fini ; le panneau : ${await panelText(s)}`);
  });
  const error = await inPanel<string>(s, `return doc.querySelector('[data-testid="chat-turn-error"]')?.innerText ?? ""`);
  if (error) throw new Error(`l'agent dit : ${error}`);
  const said = (await answers(s)).slice(before).join("\n");
  if (/Please run \/login|Login expired|Not logged in/i.test(said)) throw new Unverified("agent non connecté à Claude (connexion expirée)");
  return said;
}
