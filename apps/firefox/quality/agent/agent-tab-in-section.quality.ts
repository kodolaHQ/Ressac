import { afterAll, expect } from "vitest";
import { dispatch, state } from "../../e2e/firefox.ts";
import { inUi } from "../../e2e/ui.ts";
import { acceptCard, inPanel, openChat, say } from "../chat.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/agent/agent-tab-in-section.md: a real search, watched until its end.
// Not checked: « Garder dans mes onglets », an entry of a native menu (the store's keepTab is the unit test's).
let s: Session | undefined;
afterAll(async () => s?.close());

type Seen = { tab?: string; band: boolean; stop: boolean; halo: boolean; pill: boolean; section: boolean };

journey("agent/agent-tab-in-section", "agent", { timeout: 40 * 60_000 }, async (ctx) => {
  s = await openSession({ agentView: "chat" });
  ctx.session = s;
  const { m } = s;
  // Google gives a fresh profile its captcha (agent-read-tab-card).
  await dispatch(m, { type: "chooseEngine", engine: "duckduckgo" });
  await openChat(s);
  const windowId = (await state(m)).windows[0]!.id;
  await dispatch(m, { type: "openTab", windowId, url: "https://example.org/" });
  const mine = async () => {
    const w = (await state(m)).windows[0]!;
    return w.active[w.activeSpace];
  };
  const own = (await mine())!;
  // The packaged pass keeps ressacqa's profile: an agent's tab left by an earlier pass is not this search's.
  const before = new Set(Object.keys((await state(m)).tabs));
  const seen: Seen = { band: false, stop: false, halo: false, pill: false, section: false };
  let shown = false;
  const answer = await say(s, "Cherche sur le web les horaires des marées à Saint-Malo demain, lis une des pages trouvées, puis donne-les en deux lignes avec l'adresse de la page.", {
    ms: 8 * 60_000,
    meanwhile: async () => {
      while (await inPanel<boolean>(s!, `return !!doc.querySelector('[data-testid="chat-stop"]')`)) {
        // Each card (the engine's results, a page) is accepted as the user would.
        await acceptCard(s!);
        const st = await state(m);
        seen.tab ??= Object.values(st.tabs).find((t) => t.profile === "agent" && !before.has(t.id))?.id;
        if (!seen.tab || !st.tabs[seen.tab]) continue;
        seen.section ||= await inUi<boolean>(m, `return !!doc.querySelector('[data-testid="agent-tabs"]')`);
        // First over the user's own tab (the vignette), then on the agent's (its band).
        if (!seen.pill) {
          if (!shown && (await mine()) !== own) await dispatch(m, { type: "activateTab", id: own });
          shown = true;
          seen.pill = await m.execute<boolean>(`const f = document.getElementById("ressac-agent-pill"); return !!f && f.clientWidth > 0 && !!f.contentDocument?.querySelector('[data-testid="agent-pill"]')`);
          continue;
        }
        if ((await mine()) !== seen.tab) await dispatch(m, { type: "activateTab", id: seen.tab });
        const band = await m.execute<{ shown: boolean; stop: boolean } | null>(`const b = document.querySelector('[data-testid="search-band"]'); return b && { shown: b.hasAttribute("data-shown"), stop: [...b.querySelectorAll("button")].some((x) => !x.hidden && x.textContent === "Arrêter") }`);
        seen.band ||= !!band?.shown;
        seen.stop ||= !!band?.shown && band.stop;
        seen.halo ||= await m.execute<boolean>(`return document.documentElement.hasAttribute("ressac-agent-working")`);
      }
    },
  });
  expect(seen.tab, `l'agent n'a pas cherché dans un onglet ; il a répondu : ${answer}`).toBeTruthy();
  expect(seen).toMatchObject({ band: true, stop: true, halo: true, pill: true, section: true });
  expect(answer).toMatch(/\d{1,2}\s?[h:]\s?\d{2}/);
  expect(answer).toMatch(/[a-z0-9-]+\.(fr|com|net|org|info)/);
});
