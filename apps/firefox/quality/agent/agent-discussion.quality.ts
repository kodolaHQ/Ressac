import { afterAll, expect } from "vitest";
import { dispatch, state, waitFor } from "../../e2e/firefox.ts";
import { click, inUi, waitUi } from "../../e2e/ui.ts";
import { compose, inPanel, openChat, say, waitPanel } from "../chat.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Cards journeys/agent/agent-first-answer.md and agent-at-page.md: the real agent in the « Discussion » view, one session.
let s: Session | undefined;
afterAll(async () => s?.close());

const session = async () => {
  s ??= await openSession({ agentView: "chat" });
  await dispatch(s.m, { type: "chooseEngine", engine: "duckduckgo" });
  await openChat(s);
  return s;
};

journey("agent/agent-first-answer", "agent", { timeout: 40 * 60_000 }, async (ctx) => {
  const s = (ctx.session = await session());
  expect(await inPanel(s, `return doc.querySelector('[data-testid="chat-input"]').placeholder`)).toBe("Demandez quelque chose à l'agent (/ pour les commandes, @ pour citer)");
  expect(await inPanel(s, "return doc.body.innerText")).toContain("Passeport masqué avant l'envoi");
  const seen = new Set<string>();
  const answer = await say(s, "Donne-moi trois idées de nom pour un chat, en français", {
    meanwhile: async () => {
      // The whole turn: what the working line says, in order.
      while (await inPanel<boolean>(s, `return !!doc.querySelector('[data-testid="chat-stop"]')`)) {
        const line = await inPanel<string>(s, `return doc.querySelector('[data-testid="chat-working"]')?.innerText ?? ""`);
        for (const t of ["Réfléchit…", "Écrit…"]) if (line.includes(t)) seen.add(t);
      }
    },
  });
  expect(answer.length).toBeGreaterThan(10);
  expect(seen.size, "ni « Réfléchit… » ni « Écrit… » pendant la réponse").toBeGreaterThan(0);
  await click(s.m, '[data-testid="chat-picker"]', { frame: "agent" });
  await waitPanel(s, `return /trois idées/.test(doc.querySelector('[data-testid="chat-list"]')?.innerText ?? "")`);
  await click(s.m, '[data-testid="chat-list-close"]', { frame: "agent" });
});

journey("agent/agent-at-page", "agent", { timeout: 40 * 60_000 }, async (ctx) => {
  const s = (ctx.session = await session());
  const { m } = s;
  const windowId = (await state(m)).windows[0]!.id;
  await dispatch(m, { type: "openTab", windowId, url: "https://fr.wikipedia.org/wiki/Mascaret" });
  await waitFor(m, "return gBrowser.selectedBrowser.webProgress.isLoadingDocument ? '' : gBrowser.selectedBrowser.currentURI.spec", (u: string) => u.includes("/Mascaret"), 60_000);
  const card = () => inUi<boolean>(m, `return !!doc.querySelector('[data-testid="permission-request"]')`);
  await click(m, '[data-testid="chat-page-suggestion"]', { frame: "agent" });
  const question = "Sur combien de fleuves, rivières et baies dans le monde ce phénomène se produit-il ? Réponds avec le nombre seulement.";
  const drafted = await inPanel<string>(s, `return doc.querySelector('[data-testid="chat-input"]').value`);
  let asked = false;
  const answer = await say(s, `${drafted}${question}`, {
    meanwhile: async () => {
      while (!asked && (await inPanel<boolean>(s, `return !!doc.querySelector('[data-testid="chat-stop"]')`))) asked = await card();
    },
  });
  expect(asked, "une carte demande l'accès à une page citée").toBe(false);
  expect(answer).toMatch(/\b80\b/);
  expect(await inPanel(s, `return doc.querySelector('[data-testid="chat-user-pages"]')?.innerText ?? ""`)).toContain("Mascaret");

  await compose(s, "/");
  await waitPanel(s, `return !!doc.querySelector('[data-testid="chat-command-menu"]')`);
  await compose(s, "/cher");
  await waitPanel(s, `return [...doc.querySelectorAll('[data-testid="chat-menu-item"]')].some((e) => /cherche/.test(e.innerText))`);
  await compose(s, "");

  await click(m, '[data-testid="access-pill"]');
  await click(m, '[data-testid="access-bubble"] button', { text: "Couper l'accès" });
  await say(s, "Relis la page de mon onglet actif et donne son premier mot.", {
    meanwhile: async () => {
      await waitUi(m, `return !!doc.querySelector('[data-testid="permission-request"]')`, [], 3 * 60_000);
      await click(m, '[data-testid="permission-request"] button[data-main]');
    },
  });
});
