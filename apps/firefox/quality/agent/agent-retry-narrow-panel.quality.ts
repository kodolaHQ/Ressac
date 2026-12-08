import fs from "node:fs";
import path from "node:path";
import { afterAll } from "vitest";
import { dispatch, state, waitFor } from "../../e2e/firefox.ts";
import { click, inUi, waitUi } from "../../e2e/ui.ts";
import { AGENT_WIDTH_MIN } from "../../shared/model.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/agent/agent-retry-narrow-panel.md, on fixed data: the fake docker fails the start with a long unbreakable
// text. The real agent fails only by cutting the machine's network or Claude's service, neither of which a run may do to
// the owner's machine and account; the defect (0.1.41) was the panel's layout, which the fake failure shows the same way.
let s: Session | undefined;
afterAll(async () => s?.close());

// An id-like message with no space: what pushed « Réessayer » out of the panel.
const LONG = `sha256:${"9f3c2a7b".repeat(16)}/var/lib/containers/storage/overlay/${"ab12".repeat(12)}/diff`;

journey("agent/agent-retry-narrow-panel", "agent", { timeout: 5 * 60_000 }, async (ctx) => {
  s = await openSession({ fixedData: true, env: { FAKE_DOCKER_FAILURE: "1", FAKE_DOCKER_FAILURE_MESSAGE: LONG } });
  ctx.session = s;
  const { m } = s;
  const win = (await state(m)).windows[0]!;
  // « Largeur du panneau agent » at its minimum: a smaller width is clamped to it.
  await dispatch(m, { type: "agentPanelWidth", width: 0 });
  await dispatch(m, { type: "toggleAgentPanel", windowId: win.id });
  await waitFor(m, "return Math.round(document.getElementById('ressac-agent').getBoundingClientRect().width)", (v) => v === AGENT_WIDTH_MIN, 15_000);
  const RETRY = '[data-testid="chat-retry"], [data-testid="chat-open-retry"]';
  await waitUi(m, "return !!doc.querySelector(arguments[0])", [RETRY], 60_000, "agent").catch(async () => {
    throw new Error(`no « Réessayer » after the failed start; the panel shows: ${await inUi<string>(m, "return doc.body.innerText", [], "agent")}`);
  });
  const layout = await inUi<{ text: string; scroll: boolean; retry: { left: number; right: number; top: number; bottom: number; label: string } | null; width: number; height: number }>(
    m,
    `const b = doc.querySelector(arguments[0]);
     const line = b.closest(".line");
     const r = b.getBoundingClientRect();
     // Every element of the panel: none scrolls sideways.
     const scroll = [...doc.querySelectorAll("*")].some((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "visible" && getComputedStyle(e).overflowX !== "hidden");
     return { text: line.querySelector("[role=alert]").textContent, scroll, retry: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, label: b.textContent }, width: doc.documentElement.clientWidth, height: doc.documentElement.clientHeight };`,
    [RETRY],
    "agent",
  );
  const problems: string[] = [];
  if (!/n'a pas pu|s'est arrêtée/.test(layout.text) || !layout.text.includes(LONG.slice(0, 30))) problems.push(`message d'erreur inattendu : ${layout.text.slice(0, 200)}`);
  if (layout.scroll) problems.push("une barre de défilement horizontale dans le panneau");
  const r = layout.retry!;
  if (r.label !== "Réessayer") problems.push(`bouton « ${r.label} » au lieu de « Réessayer »`);
  if (r.left < 0 || r.right > layout.width || r.top < 0 || r.bottom > layout.height) problems.push(`« Réessayer » coupé : ${Math.round(r.left)}-${Math.round(r.right)} px pour un panneau de ${layout.width} px`);
  if (problems.length) throw new Error(problems.join(" ; "));
  // Réessayer starts again: a new build call on the fake docker.
  const calls = path.join(s.w.dataDir, "workspace", "fake-docker-calls.log");
  const builds = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").filter((l) => l.startsWith("build")).length : 0);
  const before = builds();
  await click(m, RETRY, { frame: "agent" });
  await waitFor(m, "return 1", () => builds() > before, 30_000).catch(() => {
    throw new Error("« Réessayer » n'a pas relancé le démarrage (aucune nouvelle construction)");
  });
  // « Mode de l'agent »: in the discussion view, the header's chip opens Navigateur and Atelier.
  await click(m, '[data-testid="chat-mode-chip"]', { frame: "agent" });
  const modes = await waitUi<string[]>(
    m,
    `const w = doc.documentElement.clientWidth;
     const b = [...doc.querySelectorAll('[data-testid="chat-mode-browser"], [data-testid="chat-mode-workshop"]')];
     return b.length === 2 && b.map((x) => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.right <= w && r.width > 0 ? x.textContent.trim() : ""; });`,
    [],
    10_000,
    "agent",
  );
  for (const mode of ["Navigateur", "Atelier"]) if (!modes.includes(mode)) throw new Error(`« ${mode} » absent ou coupé dans « Mode de l'agent » (${modes.join(", ")})`);
});
