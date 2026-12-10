import { afterAll, expect } from "vitest";
import { inUi, pressKeys, typeText, waitUi } from "../../e2e/ui.ts";
import { finished, panelText, stopMachine, waitMachine } from "../chat.ts";
import { packaged } from "../packaged.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/command-bar/cmdt-ask-agent-handoff.md: a question sent from ⌘T while the agent's machine is stopped, then ⌘T
// again during its start: the letters typed stay there, the question reaches the agent, which answers it.
let s: Session | undefined;
afterAll(async () => s?.close());

const inField = "return doc.activeElement?.dataset.testid === 'command-input' && document.activeElement === document.getElementById('ressac-sidebar')";

journey("command-bar/cmdt-ask-agent-handoff", "command-bar", { timeout: 40 * 60_000 }, async (ctx) => {
  if (packaged()) return "build packagé : le profil n'est pas neuf";
  s = await openSession({ agentView: "chat" });
  ctx.session = s;
  const { m } = s;
  await waitMachine();
  stopMachine();
  await pressKeys(m, "Meta+t");
  await waitUi(m, inField);
  await pressKeys(m, "Tab");
  await waitUi(m, "return doc.querySelector('[data-testid=\"command-mode\"] [aria-current=\"true\"]')?.textContent.trim() === 'Demander'");
  await inUi(m, `const f = doc.activeElement; f.value = arguments[0]; f.dispatchEvent(new ui.Event("input", { bubbles: true }));`, ["Quelle est la capitale de l'Islande ?"]);
  await pressKeys(m, "Enter");
  // A history answer comes first: « Demander à l'agent » is its last line. None here (a fresh profile): straight to the agent.
  await waitUi(m, "return !doc.querySelector('[data-testid=\"command-bar\"]')");
  // The panel's own focus request and its retries (100 and 500 ms, AgentPanel.svelte) are over.
  await new Promise((r) => setTimeout(r, 1000));
  await pressKeys(m, "Meta+t");
  await waitUi(m, inField);
  await typeText(m, "maree");
  await finished(s, 0, 15 * 60_000).then(
    (answer) => expect(answer).toMatch(/Reykjav[ií]k/i),
    async (e) => {
      throw new Error(`la question de ⌘T n'a pas eu de réponse (${e instanceof Error ? e.message : e}) ; le panneau : ${await panelText(s!)}`);
    },
  );
  // The agent started and answered meanwhile: ⌘T still has the keyboard, and its letters.
  if (!(await inUi<boolean>(m, inField))) throw new Error("l'agent a repris le clavier à ⌘T");
  expect(await inUi(m, "return doc.activeElement.value")).toBe("maree");
});
