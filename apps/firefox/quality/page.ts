// A tab's own page, read in its content (chrome context before and after).
import { dispatch, state, waitFor } from "../e2e/firefox.ts";
import { inBrowser } from "../e2e/sites.ts";
import type { Session } from "./session.ts";

const tabOf = (id: string) => `gBrowser.tabs.find((t) => t.getAttribute("ressac-tab-id") === ${JSON.stringify(id)})`;

/** Runs `body` in the tab's page. */
export const inPage = <T>({ m }: Session, tabId: string, body: string): Promise<T> => inBrowser<T>(m, `${tabOf(tabId)}.linkedBrowser`, body);

/** The tab's address once its page has loaded and the address passes `ok`. */
export const loaded = ({ m }: Session, tabId: string, ok: (url: string) => boolean, ms = 60_000) =>
  waitFor<string>(m, `const b = ${tabOf(tabId)}?.linkedBrowser; return !b || b.webProgress.isLoadingDocument ? "" : b.currentURI.spec`, (u) => !!u && u !== "about:blank" && ok(u), ms);

/** What `act` opened: the new tab's id. */
export async function newTab({ m }: Session, act: () => Promise<unknown>, ms = 20_000): Promise<string> {
  const before = new Set(Object.keys((await state(m)).tabs));
  await act();
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    const id = Object.keys((await state(m)).tabs).find((t) => !before.has(t));
    if (id) return id;
  }
  throw new Error("aucun nouvel onglet");
}

/** A tab the user opens (one without `agentReached` counts as the agent's: nothing is masked there). */
export async function openPage(s: Session, url: string): Promise<string> {
  const windowId = await s.m.execute<string>("return window.ressacWindow.windowId");
  const id = await newTab(s, () => dispatch(s.m, { type: "openTab", windowId, url, agentReached: false }));
  await loaded(s, id, () => true);
  return id;
}
