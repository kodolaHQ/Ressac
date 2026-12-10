import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect } from "vitest";
import { dispatch, state } from "../../e2e/firefox.ts";
import { click, inUi, waitUi } from "../../e2e/ui.ts";
import { writeWidget } from "../../e2e/workflows.ts";
import { waitMachine } from "../chat.ts";
import { packaged } from "../packaged.ts";
import { journey } from "../results.ts";
import { CONTAINER, machineShell, openSession, type Session } from "../session.ts";

// Card journeys/home-widgets/home-widget-writer.md: a widget an agent writes, updated with the machine stopped. Its feed is
// three titles of its own (no web): what is checked is who writes, and that the machine starts for it.
let s: Session | undefined;
afterAll(async () => s?.close());

const TITLES = ["La marée de dimanche atteint un coefficient de 112", "Le mascaret remonte la Dordogne", "Un phare breton rouvre au public"];

journey("home-widgets/home-widget-writer", "home-widgets", { timeout: 40 * 60_000 }, async (ctx) => {
  if (packaged()) return "build packagé : rien n'est installé chez l'utilisateur";
  s = await openSession({ agentView: "chat" });
  ctx.session = s;
  const { m, w } = s;
  await waitMachine();
  await dispatch(m, { type: "enableLab" });
  await writeWidget(w.dataDir, "resume", {
    name: "Résumé",
    harvest: { hours: ["07:00"], maxDurationMinutes: 10 },
    workflow: {
      version: 1,
      blocks: [
        { id: "titres", type: "code", params: { source: "titres.mjs" } },
        { id: "resume", type: "ai.write", params: { perItem: true, field: "resume", prompt: "Réécris ce titre en majuscules, sans rien ajouter. --- DÉBUT --- {titre} --- FIN ---" } },
        { id: "sortie", type: "output", params: { to: "widget" } },
      ],
      links: [
        { from: "titres", to: "resume" },
        { from: "resume", to: "sortie" },
      ],
    },
    files: { "titres.mjs": `export default async () => ${JSON.stringify(TITLES.map((titre) => ({ titre })))};\n`, "example.json": "[]" },
  });
  await waitUi(m, `return !!doc.querySelector('[data-testid="widget-resume"]')`, [], 30_000);
  // Asleep until now: nothing asked the machine anything.
  expect(() => machineShell("true"), "la machine tourne déjà").toThrow();
  await click(m, '[data-testid="widget-resume"] button[aria-label="Options du widget"]');
  await click(m, '[role="menuitem"]', { text: "Mettre à jour maintenant" });
  const data = path.join(w.dataDir, "widgets", "resume", "data.json");
  const stateFile = path.join(w.dataDir, "widgets", "resume", "state.json");
  await expect
    .poll(
      () => {
        const st = JSON.parse(readFileSync(stateFile, "utf8")) as { status: string; error?: string };
        if (st.status === "error") throw new Error(`le widget n'est pas rédigé : ${st.error}`);
        return existsSync(data) ? readFileSync(data, "utf8") : "";
      },
      { timeout: 12 * 60_000, interval: 1000 },
    )
    .toMatch(/MASCARET/);
  expect(machineShell(`podman ps --format '{{.Names}}'`)).toContain(CONTAINER);
  await dispatch(m, { type: "openSettings", windowId: (await state(m)).windows[0]!.id });
  await click(m, '[data-testid="settings-nav-agent"]');
  await waitUi(m, `return /Claude/.test(doc.querySelector('[data-testid="ai-writer-path"]')?.textContent ?? "")`);
  expect(await inUi(m, `return !!doc.querySelector('[data-testid="ai-writer-unavailable"]')`)).toBe(false);
});
