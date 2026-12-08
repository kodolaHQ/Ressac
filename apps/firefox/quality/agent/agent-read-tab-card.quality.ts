import { afterAll, expect, it } from "vitest";
import { dispatch, state } from "../../e2e/firefox.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/agent/agent-read-tab-card.md: the agent asks to read a tab, « Autoriser une fois », the answer uses the page (and the web).
let s: Session | undefined;
afterAll(async () => s?.close());

// A fresh machine, the hand-over from Docker, then the answer: under a minute measured, much longer when the VM image or Claude Code must be downloaded first.
it("answers from the page it was allowed to read, and from the web", { timeout: 40 * 60_000 }, async () => {
  s = await openSession();
  const windowId = (await state(s.m)).windows[0]!.id;
  // A fresh profile gets Google's captcha after a few runs: the agent's web search then never returns (measured, as in e2e/readme-shots.e2e.ts).
  await dispatch(s.m, { type: "chooseEngine", engine: "duckduckgo" });
  await dispatch(s.m, { type: "openTab", windowId, url: "https://fr.wikipedia.org/wiki/Mascaret" });
  // The tab's title is never in the question: only a page read can give it.
  // Together: a failure of either is this test's, never an unhandled rejection left behind (ask is called first, the card waits for its question).
  const [answer] = await Promise.all([s.ask("Lis la page de mon onglet actif, puis cherche sur le web une actualité récente sur son sujet. Réponds en trois lignes au plus, la première commençant par le premier mot du titre de la page.", "Mascaret"), s.answerCard("allow")]);
  expect(answer).toMatch(/Mascaret/);
});
