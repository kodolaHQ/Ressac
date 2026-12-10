import net from "node:net";
import { afterAll, expect } from "vitest";
import { appWindowExpr, inAppView, rowButton, rowState } from "../../e2e/apps.ts";
import { dispatch, state, waitFor } from "../../e2e/firefox.ts";
import { inSiteBar, inSiteView, siteWindowExpr } from "../../e2e/sites.ts";
import { click, inUi, pressKeys, waitUi } from "../../e2e/ui.ts";
import { acceptCard, inPanel, openChat, say } from "../chat.ts";
import { packaged } from "../packaged.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";
import { Unverified } from "../util.ts";

// Cards journeys/apps/apps-agent-app.md and apps-site-app-open.md: the real agent in the lab's « Atelier » mode builds a web
// app, then a site app. Minutes of Claude each: release tier.
let s: Session | undefined;
afterAll(async () => s?.close());

const taken = (port: number) =>
  new Promise<boolean>((done) => {
    const c = net.connect(port, "127.0.0.1", () => (c.destroy(), done(true))).on("error", () => done(false));
  });

const session = async () => {
  if (s) return s;
  // The owner's own machine, when up, holds these ports on the Mac.
  if ((await Promise.all(Array.from({ length: 20 }, (_, i) => taken(5300 + i)))).some(Boolean)) throw new Unverified("le Ressac de l'utilisateur occupe les ports des applis");
  // The machine only forwards 5300-5319, not the quality runs' own range: an app could not be opened there.
  s = await openSession({ agentView: "chat", fresh: true, env: { RESSAC_CONTAINER_PORTS: "5300-5319" } });
  await dispatch(s.m, { type: "enableLab" });
  await dispatch(s.m, { type: "chooseAgentMode", mode: "workshop" });
  // Asked while the machine starts: a project made then used to stay out of Applications (0.1.21).
  await openChat(s);
  return s;
};
/** Accepts the cards the agent puts up for as long as it works. */
const accepting = (s: Session) => async () => {
  while (await inPanel<boolean>(s, `return !!doc.querySelector('[data-testid="chat-stop"]')`)) {
    await acceptCard(s, /(^|\.)youtube\.com$/);
    await new Promise((r) => setTimeout(r, 1000));
  }
};
const rows = (m: Session["m"], prefix: string) => inUi<string[]>(m, `return [...doc.querySelectorAll('[data-testid="page-applications"] li[data-testid^="' + arguments[0] + '"]')].map((e) => e.dataset.testid.slice(arguments[0].length))`, [prefix]);

journey("apps/apps-agent-app", "apps", { timeout: 60 * 60_000, tier: "release" }, async (ctx) => {
  if (packaged()) return "build packagé : rien n'est installé chez l'utilisateur";
  const s = (ctx.session = await session());
  const { m } = s;
  const said = await say(s, "Fais-moi une petite appli web, dans un dossier « horloge », qui affiche l'heure en grand, à la minute près (par exemple 14:05). Ne la lance pas : je le ferai depuis Applications.", { ms: 20 * 60_000, meanwhile: accepting(s) });
  await pressKeys(m, "Meta+Shift+a");
  await waitUi(m, `return !!doc.querySelector('[data-testid="page-applications"]')`);
  await expect.poll(() => rows(m, "app-"), { timeout: 60_000, message: `l'appli n'est pas dans Applications ; l'agent a dit : ${said}` }).toContain("horloge");
  await rowButton(m, "horloge", "Lancer");
  // Ends « En marche » or « En erreur », whose reason the recap gives (the row's tooltip).
  const launched = () => inUi<string>(m, `const e = doc.querySelector('[data-testid="app-horloge"]'); return e.dataset.state === "error" ? "erreur : " + e.querySelector(".state").title : e.dataset.state`);
  await expect.poll(launched, { timeout: 3 * 60_000 }).toMatch(/^(running|erreur)/);
  expect(await launched(), "l'appli ne se lance pas").toBe("running");
  await rowButton(m, "horloge", "Ouvrir");
  await waitFor(m, `return !!${appWindowExpr("horloge")}`, (v) => v === true, 30_000);
  await expect.poll(() => inAppView<string>(m, "horloge", "return document.body?.innerText ?? ''").catch(() => ""), { timeout: 30_000 }).toMatch(/\d{1,2}\s*[:h]\s*\d{2}/);
  await m.execute(`${appWindowExpr("horloge")}.close()`);
  await rowButton(m, "horloge", "Arrêter");
  await rowState(m, "horloge", "stopped", 60_000);
});

journey("apps/apps-site-app-open", "apps", { timeout: 60 * 60_000, tier: "release" }, async (ctx) => {
  if (packaged()) return "build packagé : rien n'est installé chez l'utilisateur";
  const s = (ctx.session = await session());
  const { m } = s;
  const said = await say(s, "Fais une appli de site YouTube qui cache les Shorts.", { ms: 20 * 60_000, meanwhile: accepting(s) });
  if ((await state(m)).windows[0]) await pressKeys(m, "Meta+Shift+a");
  await waitUi(m, `return !!doc.querySelector('[data-testid="page-applications"]')`);
  const sites = async () => (await rows(m, "site-")).filter((id) => /youtube|yt|short/i.test(id));
  await expect.poll(sites, { timeout: 60_000, message: `l'appli de site n'est pas dans Applications ; l'agent a dit : ${said}` }).not.toEqual([]);
  const id = (await sites())[0]!;
  await click(m, `[data-testid="site-${id}-open"]`);
  await waitFor(m, `return !!${siteWindowExpr(id)}`, (v) => v === true, 30_000);
  /** The card shown in the app's window, then its main button, once armed. */
  const card = async (testid: string, button: string) => {
    let text = "";
    await expect
      .poll(async () => (text = (await inSiteBar<string>(m, id, `return doc.querySelector('[data-testid="${testid}"][data-armed]')?.textContent ?? ""`).catch(() => "")) ?? ""), { timeout: 60_000, message: `la carte ${testid} ne s'affiche pas` })
      .not.toBe("");
    await inSiteBar(m, id, `doc.querySelector('[data-testid="${button}"]').click(); return true;`);
    return text;
  };
  const start = await card("site-start-card", "accept-start");
  for (const t of ["Ouvrir l'appli", "youtube.com"]) expect(start).toContain(t);
  const grant = await card("site-grant-card", "grant-site");
  for (const t of ["Autoriser les retouches de", "youtube.com"]) expect(grant).toContain(t);
  await expect.poll(() => inSiteView<string>(m, id, "return location.host").catch(() => ""), { timeout: 60_000 }).toBe("www.youtube.com");
  // Signed out, YouTube's home is empty: its results page is not.
  await inSiteView(m, id, `location.href = "https://www.youtube.com/results?search_query=chat+drole"`);
  // Videos drawn (an empty page hides every Short), and no Short in sight: the sidebar's entry and the shelves.
  const seen = `const shown = (q) => [...document.querySelectorAll(q)].filter((e) => e.checkVisibility() && e.getBoundingClientRect().height > 0).length;
    return { videos: shown('a[href^="/watch"]') > 2, shorts: shown('a[href^="/shorts"], a[title="Shorts"], ytd-reel-shelf-renderer') };`;
  await expect.poll(() => inSiteView(m, id, seen).catch(() => null), { timeout: 60_000, message: "des Shorts sont visibles, ou aucune vidéo" }).toEqual({ videos: true, shorts: 0 });
});
