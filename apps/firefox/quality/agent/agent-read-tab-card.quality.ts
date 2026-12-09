import { afterAll, expect } from "vitest";
import { dispatch, state } from "../../e2e/firefox.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/agent/agent-read-tab-card.md: the agent asks to read the tab, « Autoriser une fois », the answer uses the page.
// Not checked here: the agent's web search (the card does not ask for it).
let s: Session | undefined;
afterAll(async () => s?.close());

// A fresh machine, the hand-over from Docker, then the answer: under a minute measured, much longer when the VM image or Claude Code must be downloaded first.
journey("agent/agent-read-tab-card", "agent", { timeout: 40 * 60_000 }, async (ctx) => {
  s = await openSession();
  ctx.session = s;
  const windowId = (await state(s.m)).windows[0]!.id;
  // Should the agent search the web anyway: a fresh profile gets Google's captcha after a few runs and the search never returns (measured, as in e2e/readme-shots.e2e.ts).
  await dispatch(s.m, { type: "chooseEngine", engine: "duckduckgo" });
  await dispatch(s.m, { type: "openTab", windowId, url: "https://fr.wikipedia.org/wiki/Mascaret" });
  // The tab list gives titles and addresses, not text: « 80 » is only in the article's body (its lead: « près de 80 fleuves, rivières et baies »).
  // Together: a failure of either is this test's, never an unhandled rejection left behind (ask is called first, the card waits for its question).
  const [answer] = await Promise.all([
    s.ask("D'après la page de mon onglet actif, sur combien de fleuves, rivières et baies dans le monde ce phénomène se produit-il ? Réponds en une seule ligne qui commence par REPONSE: suivi du nombre.", "REPONSE"),
    s.answerCard("allow"),
  ]);
  expect(answer).toMatch(/\b80\b/);
});
