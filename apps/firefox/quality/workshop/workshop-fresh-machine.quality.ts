import { afterAll } from "vitest";
import { dispatch, state } from "../../e2e/firefox.ts";
import { click, inUi, waitUi } from "../../e2e/ui.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/workshop/workshop-fresh-machine.md: the session starts with no machine (its home wiped), Ressac creates
// one, the agent answers « Bonjour », Réglages › Atelier says the machine runs.
// Not checked: the panel's passing texts (« Préparation de l'agent… », « Téléchargement de l'atelier : N % »,
// « L'atelier démarre… »): the real machine cannot be held on them, and the panel waits for the hand-over to the new
// machine before it opens (session.ts: a panel opened during the hand-over is cut).
let s: Session | undefined;
afterAll(async () => s?.close());

journey("workshop/workshop-fresh-machine", "workshop", { timeout: 40 * 60_000, tier: "release" }, async (ctx) => {
  s = await openSession({ fresh: true });
  ctx.session = s;
  const { m } = s;
  const answer = await s.ask("Bonjour ! Réponds en une seule ligne qui commence par SALUT:", "SALUT");
  if (!answer) throw new Error("la discussion s'est ouverte mais aucune réponse à « Bonjour »");
  await dispatch(m, { type: "openSettings", windowId: (await state(m)).windows[0]!.id });
  await click(m, '[data-testid="settings-nav-workshop"]');
  await waitUi(
    m,
    "return doc.querySelector('[data-testid=\"machine-state\"]')?.textContent.trim() === 'Démarrée' && /\\d Go de mémoire · [\\d,.]+ Go sur le disque/.test(doc.querySelector('[data-testid=\"machine-usage\"]')?.textContent ?? '')",
    [],
    60_000,
  ).catch(async () => {
    throw new Error(`Réglages › Atelier : ${await inUi<string>(m, "return doc.querySelector('[data-testid=\"settings-workshop\"]')?.innerText.replace(/\\s+/g, ' ').slice(0, 300) ?? 'absent'")}`);
  });
});
