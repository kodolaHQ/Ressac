import { afterAll, expect } from "vitest";
import { click, inUi, waitUi } from "../../e2e/ui.ts";
import { openChat, say, waitMachine } from "../chat.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/first-launch/first-welcome-ai.md: the welcome's « IA » path on a machine that does not exist yet, to the
// agent's first answer. The machine and the search model are downloaded for real: release tier.
let s: Session | undefined;
afterAll(async () => s?.close());

const LAYER = '[data-testid="welcome-layer"]';

journey("first-launch/first-welcome-ai", "first-launch", { timeout: 60 * 60_000, tier: "release" }, async (ctx) => {
  s = await openSession({ fresh: true, agentView: "chat", env: { RESSAC_SKIP_WELCOME: "0" } });
  ctx.session = s;
  const { m } = s;
  const page = (n: number) => waitUi(m, "return !!doc.querySelector(arguments[0])", [`${LAYER} [data-testid="welcome-${n}"]`], 30_000);
  const press = (id: string) => click(m, `${LAYER} [data-testid="${id}"]`);
  const shows = (wanted: string, ms = 30_000) =>
    waitUi(m, "return doc.querySelector(arguments[0])?.innerText.replace(/\\s+/g, ' ').includes(arguments[1])", [LAYER, wanted], ms).catch(async () => {
      throw new Error(`l'accueil n'affiche pas « ${wanted} » ; il affiche : ${await inUi<string>(m, "return doc.querySelector(arguments[0])?.innerText.replace(/\\s+/g, ' ').slice(0, 400) ?? ''", [LAYER])}`);
    });
  for (const n of [1, 2, 3, 8, 9]) {
    await page(n);
    await press("welcome-next");
  }
  await page(4);
  await shows("Ressac télécharge son atelier (environ");
  await press("welcome-tier-ai");
  await press("welcome-next");
  await page(5);
  await shows("Brancher un agent");
  await shows("Préparation de l'atelier", 5 * 60_000);
  await shows("L'atelier est prêt : Ressac le démarre quand l'agent en a besoin.", 15 * 60_000);
  await press("welcome-next");
  await page(6);
  await shows("La recherche par le sens");
  if (await inUi<boolean>(m, "return !!doc.querySelector(arguments[0])", [`${LAYER} [data-testid="welcome-pull"]`])) await press("welcome-pull");
  await press("welcome-next");
  await page(7);
  await press("welcome-finish");
  await waitUi(m, "return !doc.querySelector(arguments[0])", [LAYER]);
  await waitMachine();
  await openChat(s);
  expect((await say(s, "Bonjour")).length).toBeGreaterThan(0);
});
