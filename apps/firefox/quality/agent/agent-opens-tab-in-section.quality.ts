import { afterAll, expect } from "vitest";
import { dispatch, state } from "../../e2e/firefox.ts";
import { waitUi } from "../../e2e/ui.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/agent/agent-opens-tab-in-section.md: the real agent asked to open an address, « Autoriser » on the address
// card, the tab lands in the sidebar's « Agent » section. example.org: harmless, no account, nothing to sign in to.
let s: Session | undefined;
afterAll(async () => s?.close());

const URL = "https://example.org/?q=essai";

journey("agent/agent-opens-tab-in-section", "agent", { timeout: 40 * 60_000 }, async (ctx) => {
  s = await openSession();
  ctx.session = s;
  const { m } = s;
  // Should the agent search anyway: DuckDuckGo, Google gives a fresh profile its captcha (agent-read-tab-card).
  await dispatch(m, { type: "chooseEngine", engine: "duckduckgo" });
  // Together: a failure of either is this test's (agent-read-tab-card does the same).
  const [answer] = await Promise.all([
    s.ask(`Ouvre ${URL} dans un onglet, sans chercher. Quand c'est fait, réponds en une seule ligne qui commence par OUVERT:`, "OUVERT"),
    s.answerCard("allow"),
  ]);
  expect(answer).not.toBeNull();
  // The tab, opened by the agent, in the agent's own list.
  const tab = await (async () => {
    for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
      const t = Object.values((await state(m)).tabs).find((x) => x.url.startsWith("https://example.org/"));
      if (t) return t;
    }
    throw new Error(`aucun onglet example.org après « Autoriser » ; l'agent a répondu : ${answer}`);
  })();
  if (!tab.openedByAgent) throw new Error("l'onglet example.org n'est pas marqué « Ouvert par l'agent »");
  await waitUi(
    m,
    `const section = doc.querySelector('[data-testid="agent-tabs"]');
     const li = doc.querySelector(arguments[0]);
     return !!section && !!li && !!(section.compareDocumentPosition(li) & Node.DOCUMENT_POSITION_FOLLOWING) && li.querySelector(".agent")?.title === "Ouvert par l'agent";`,
    [`[data-testid="tab-${tab.id}"]`],
    15_000,
  ).catch(() => {
    throw new Error("l'onglet n'apparaît pas dans la section « Agent » de la barre");
  });
});
