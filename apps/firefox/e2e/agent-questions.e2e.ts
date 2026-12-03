import { existsSync } from "node:fs";
import { MAC } from "./platform";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Action } from "../shared/api";
import { dispatch, inWindow, newWindow, pressClosing, state, waitFor, waitWindowCount } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { callSessionTool, callTool } from "./mcp";
import { startServer } from "./server";
import { click, inUi, missingApi, pressKeys, startAgentSession, typeText, waitUi } from "./ui";

// The agent's « Read permission » questions, and the dev tools' access badge.
const REFUSED = "Accès refusé par l'utilisateur à cet onglet.";
const CARD = '[data-testid="permission-request"]';

let server: Awaited<ReturnType<typeof startServer>>;
let w: LaunchedRessac;
let m: Marionette;
beforeAll(async () => (server = await startServer()));
afterAll(() => server?.close());
beforeEach(async () => {
  w = await launchRessac();
  m = w.marionette;
  await m.setContext("chrome");
  await waitFor(m, "return !!window.ressacWindow && gBrowser.tabs.some((t) => t.hasAttribute('ressac-parking'))", (v) => v === true);
  const config = join(w.dataDir, "workspace", ".ressac", "mcp.json");
  for (const deadline = Date.now() + 20_000; !existsSync(config); await new Promise((r) => setTimeout(r, 100)))
    if (Date.now() > deadline) throw new Error("the kernel did not write its MCP config");
  // Opening the panel starts the agent's session, which takes back every access: tools are called after it.
  await startSession();
});

const startSession = () => startAgentSession(m);
afterEach(() => w?.close());

/** A new window whose panel has started its agent session: that start takes back every access, a card asked before it falls. */
async function windowWithSession(): Promise<string> {
  const h = await newWindow(m);
  await inWindow(m, h, startSession);
  return h;
}

const call = (name: string, args: Record<string, unknown> = {}) => callTool(w.dataDir, name, args);
/** As the panel's agent session: its card offers « Toujours pour cet onglet » (the main token's does not). */
const asSession = (name: string, args: Record<string, unknown> = {}) => callSessionTool(w.dataDir, name, args);
/** Opens a user tab (not the agent's) and returns its id once its page is loaded. */
async function openTab(path: string, enable = true): Promise<string> {
  const before = new Set(Object.keys((await state(m)).tabs));
  const s = await dispatch(m, { type: "openTab", windowId: (await state(m)).windows[0]!.id, url: `${server.url}${path}`, activate: enable } as Action);
  const id = Object.keys(s.tabs).find((x) => !before.has(x))!;
  if (enable)
    await waitFor(m, `return gBrowser.tabs.some((t) => t.linkedBrowser.currentURI.spec.endsWith(${JSON.stringify(path)}) && !t.linkedBrowser.webProgress.isLoadingDocument)`, (v) => v === true);
  return id;
}
const cardText = () => waitUi<string>(m, `return doc.querySelector(${JSON.stringify(CARD)})?.textContent`);
const cardGone = () => waitUi(m, `return !doc.querySelector(${JSON.stringify(CARD)})`);
const answer = (button: "Refuser" | "Autoriser une fois" | "Toujours pour cet onglet") => click(m, `${CARD} button`, { text: button });

it("Refuser: the agent gets the refusal, and the page gets the keyboard back", async () => {
  const id = await openTab("/a.html");
  await m.execute("gBrowser.selectedBrowser.focus()");
  const reading = call("read_tab", { id });
  expect(await cardText()).toContain("L'agent veut lire l'onglet « Page A »");
  await answer("Refuser");
  expect((await reading).text).toBe(REFUSED);
  await cardGone();
  await waitFor(m, "return document.activeElement === gBrowser.selectedBrowser", (v) => v === true);
});

it("the card covers the whole window, agent panel included, and gives the terminal the keyboard back", async () => {
  const id = await openTab("/a.html");
  // The panel opened on another tab, which gives the agent nothing.
  await openTab("/b.html");
  if (!(await state(m)).windows[0]!.agentPanelOpen) await dispatch(m, { type: "toggleAgentPanel", windowId: (await state(m)).windows[0]!.id });
  await waitFor(m, "return document.getElementById('ressac-agent').getBoundingClientRect().width", (v: number) => v > 0);
  await m.execute("document.getElementById('ressac-agent').focus()");
  expect(await m.execute("return document.activeElement?.id")).toBe("ressac-agent");
  const reading = call("read_tab", { id });
  await cardText();
  const sizes = await m.execute<{ frame: number; window: number; over: string }>(
    `return {
      frame: document.getElementById('ressac-sidebar').getBoundingClientRect().width,
      window: window.innerWidth,
      over: document.elementFromPoint(innerWidth - 10, innerHeight / 2)?.id,
    };`,
  );
  expect(sizes.frame).toBe(sizes.window);
  expect(sizes.over).toBe("ressac-sidebar");
  await answer("Refuser");
  await reading;
  await cardGone();
  await waitFor(m, "return document.activeElement?.id", (v) => v === "ressac-agent");
});

it("Autoriser une fois: that read only, the next one asks again; « Toujours pour cet onglet » does not ask again", async () => {
  const id = await openTab("/texte.html");
  const reading = call("read_tab", { id });
  await cardText();
  await answer("Autoriser une fois");
  expect((await reading).text).toContain("Le chat dort");
  await cardGone();
  const again = asSession("read_tab", { id });
  await cardText();
  await answer("Toujours pour cet onglet");
  expect((await again).text).toContain("Le chat dort");
  await cardGone();
  expect((await asSession("read_tab", { id })).text).toContain("Le chat dort");
  expect(await inUi(m, `return !!doc.querySelector(${JSON.stringify(CARD)})`)).toBe(false);
});

it("a tab never shown is loaded for reading", async () => {
  const id = await openTab("/texte.html", false);
  expect((await state(m)).tabs[id]).toBeTruthy();
  const reading = call("read_tab", { id });
  await cardText();
  await answer("Autoriser une fois");
  expect((await reading).text).toContain("Le chat dort");
});

it("a tab closed during the question: refused, card gone", async () => {
  const id = await openTab("/a.html");
  const reading = call("read_tab", { id });
  await cardText();
  await dispatch(m, { type: "closeTab", id });
  expect((await reading).text).toBe(REFUSED);
  await cardGone();
});

it("a tab moved to a private space during the question: refused, card gone", async () => {
  const id = await openTab("/texte.html");
  const reading = call("read_tab", { id });
  await cardText();
  const s = await state(m);
  const e = s.spaces.find((x) => x.id === s.windows[0]!.activeSpace)!;
  await dispatch(m, { type: "updateSpace", id: e.id, name: e.name, icon: e.icon, private: true, profile: e.profile } as Action);
  const r = await reading;
  expect(r.text).not.toContain("Le chat dort");
  expect(r.text).toBe(REFUSED);
  await cardGone();
});

it("the access badge shows on a tab the agent reads and Couper removes it", async () => {
  const id = await openTab("/texte.html");
  const badge = `[data-testid="tab-${id}"] [data-testid="access-pill"]`;
  expect(await inUi(m, `return !!doc.querySelector(arguments[0])`, [badge])).toBe(false);
  const reading = asSession("read_tab", { id });
  await cardText();
  await answer("Toujours pour cet onglet");
  await reading;
  await waitUi(m, `return !!doc.querySelector(arguments[0])`, [badge]);
  await click(m, badge);
  await click(m, '[data-testid="access-bubble"] button', { text: "Couper l'accès" });
  await waitUi(m, `return !doc.querySelector(arguments[0]) && !doc.querySelector('[data-testid="access-bubble"]')`, [badge]);
  // Cut: reading asks again.
  const again = call("read_tab", { id });
  await cardText();
  await answer("Refuser");
  expect((await again).text).toBe(REFUSED);
  expect(await missingApi(m)).toEqual([]);
});

const STORE = "chrome://browser/content/ressac/store.sys.mjs";
/** The handle of each open window, by its state window id. */
async function handlesById(): Promise<Record<string, string>> {
  const r: Record<string, string> = {};
  for (const h of await m.command<string[]>("WebDriver:GetWindowHandles"))
    r[await inWindow(m, h, () => m.execute<string>("return window.ressacWindow.windowId"))] = h;
  return r;
}
const activeId = () => m.execute<string>(`return (async () => (await ChromeUtils.importESModule("${STORE}").ready).windows.active())()`);
const hasCard = (h: string) => inWindow(m, h, () => inUi<boolean>(m, `return !!doc.querySelector(${JSON.stringify(CARD)})`));

/** The ✦ button (what ⌘J does too), then waits for the panel to show or hide. */
async function togglePanel(): Promise<void> {
  // The state, not the frame's hidden: a closing panel stays visible while it slides out.
  const open = async () => (await state(m)).windows[0]!.agentPanelOpen;
  const was = await open();
  await click(m, '[data-testid="agent-button"]');
  await expect.poll(open, { timeout: 10_000 }).toBe(!was);
}

it("a tab visited without talking to the agent: current_page asks", async () => {
  await openTab("/a.html");
  await togglePanel();
  await togglePanel();
  await openTab("/b.html");
  const reading = call("current_page");
  expect(await cardText()).toContain("L'agent veut lire l'onglet « Page B »");
  await answer("Refuser");
  expect((await reading).text).toBe(REFUSED);
});

it("sending a message from a tab does not share it: current_page asks, and « Toujours pour cet onglet » keeps it for the discussion", async () => {
  // Opened on the home page: it stays open on the tab opened next.
  await togglePanel();
  await openTab("/texte.html");
  expect(await m.execute("return !document.getElementById('ressac-agent').hidden")).toBe(true);
  await click(m, ".xterm-screen", { frame: "agent" });
  await typeText(m, "salut");
  await pressKeys(m, "Enter");
  await waitUi(m, "return doc.querySelector('.xterm-rows')?.textContent.replace(/\\u00a0/g, ' ').includes('received: salut')", [], 10_000, "agent");
  const reading = asSession("current_page");
  expect(await cardText()).toContain("L'agent veut lire l'onglet « Texte »");
  await answer("Toujours pour cet onglet");
  expect((await reading).text).toContain("Le chat dort");
  await cardGone();
  expect((await asSession("current_page")).text).toContain("Le chat dort");
  expect(await inUi(m, `return !!doc.querySelector(${JSON.stringify(CARD)})`)).toBe(false);
});

describe("several windows", () => {
  it("a read question shows only in the active window", async () => {
    const id = await openTab("/a.html");
    await windowWithSession();
    const handles = await handlesById();
    const active = await activeId();
    const other = Object.keys(handles).find((x) => x !== active)!;
    // Never answered: it falls when the app closes.
    call("read_tab", { id }).catch(() => {});
    await inWindow(m, handles[active]!, cardText);
    await new Promise((r) => setTimeout(r, 300));
    expect(await hasCard(handles[other]!)).toBe(false);
  });

  it("a new agent session in another window resets access: the agent asks again", async () => {
    const id = await openTab("/texte.html");
    const first = call("read_tab", { id });
    await cardText();
    await answer("Autoriser une fois");
    expect((await first).text).toContain("Le chat dort");
    await cardGone();
    const second = await windowWithSession();
    const reading = call("read_tab", { id });
    const handles = Object.values(await handlesById());
    // One window at a time: Marionette has a single current window.
    const withCard = async () => {
      const r: string[] = [];
      for (const h of handles) if (await hasCard(h)) r.push(h);
      return r;
    };
    for (const deadline = Date.now() + 10_000; (await withCard()).length !== 1; await new Promise((r) => setTimeout(r, 100)))
      if (Date.now() > deadline) throw new Error(`expected one card, got ${(await withCard()).length}`);
    await inWindow(m, (await withCard())[0]!, () => answer("Refuser"));
    expect((await reading).text).toBe(REFUSED);
  });

  it("closing the window that shows a question moves the card to the other window; closing the last one refuses it at once", async () => {
    await windowWithSession();
    const handles = await handlesById();
    const active = await activeId();
    const other = Object.keys(handles).find((x) => x !== active)!;
    // The tab lives in the window that stays: closing the card's window must not close it.
    const before = new Set(Object.keys((await state(m)).tabs));
    const s = await dispatch(m, { type: "openTab", windowId: other, url: `${server.url}/a.html` });
    const id = Object.keys(s.tabs).find((x) => !before.has(x))!;
    let settled = 0;
    const reading = call("read_tab", { id }).finally(() => (settled = Date.now()));
    await inWindow(m, handles[active]!, cardText);
    await inWindow(m, handles[active]!, () => m.execute("window.close()"));
    await waitWindowCount(m, 1);
    await m.command("WebDriver:SwitchToWindow", { handle: handles[other]!, focus: false });
    expect(await cardText()).toContain("L'agent veut lire l'onglet");
    expect(settled).toBe(0);
    const closed = Date.now();
    await m.execute("window.close()");
    expect((await reading).text).toBe(REFUSED);
    // Without the refusal the card would wait QUESTION_DELAY_MS (120 s): 10 s holds on a loaded machine and still tells.
    expect(settled - closed).toBeLessThan(10_000);
  });

  // macOS only: elsewhere the app quits with its last window.
  it.runIf(MAC)("with the last window closed (kept), the agent sees no active tab and a read is refused at once", async () => {
    const id = await openTab("/a.html");
    await pressClosing(m, "Meta+Shift+w");
    await waitWindowCount(m, 0);
    const start = Date.now();
    expect((await call("read_tab", { id })).text).toBe(REFUSED);
    // A card would wait QUESTION_DELAY_MS (120 s).
    expect(Date.now() - start).toBeLessThan(10_000);
    expect((await call("current_page")).text).toBe("Aucun onglet actif.");
  });
});
