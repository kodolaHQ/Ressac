import { fixedKeyLabel, SHORTCUT_IDS } from "../shared/shortcuts";
import { PLATFORM, keys, perSystem } from "./platform";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dispatch, state, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { click, inUi, missingApi, pressKeys, waitUi } from "./ui";

// Plan 50 Task 2: Settings › Raccourcis.

let w: LaunchedRessac;
let m: Marionette;
beforeEach(async () => {
  w = await launchRessac({ env: { RESSAC_OLLAMA_URL: "http://127.0.0.1:9" } });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await click(m, '[data-testid="settings-button"]');
  await click(m, '[data-testid="settings-nav-shortcuts"]');
  await waitUi(m, "return !!doc.querySelector(arguments[0])", ['[data-testid="shortcut-agent"]']);
});
afterEach(async () => {
  try {
    expect(await missingApi(m)).toEqual([]);
  } finally {
    await w?.close();
  }
});

const text = (sel: string) => inUi<string>(m, "return doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ').trim() ?? ''", [sel]);
const row = (id: string) => text(`[data-testid="shortcut-${id}"]`);
const has = (sel: string) => inUi<boolean>(m, "return !!doc.querySelector(arguments[0])", [sel]);
const agentOpen = async () => (await state(m)).windows[0]!.agentPanelOpen;
const waitAlert = (msg: string) => waitUi(m, "return doc.querySelector('[data-testid=\"shortcut-agent\"] [role=alert]')?.textContent === arguments[0]", [msg]);
const edit = async (id: string) => {
  await click(m, `[data-testid="shortcut-${id}-edit"]`);
  await waitUi(m, "return !!doc.querySelector(arguments[0])", [`[data-testid="shortcut-${id}-prompt"]`]);
};

describe("Settings › Raccourcis", () => {
  it("remaps, refuses, cancels and resets", async () => {
    expect(await text('[data-testid="shortcut-agent-key"]')).toBe(keys("⌘J"));

    await edit("agent");
    expect(await row("agent")).toContain("Appuyez sur la nouvelle combinaison…");
    await pressKeys(m, "Meta"); // a bare modifier does not end the capture
    expect(await has('[data-testid="shortcut-agent-prompt"]')).toBe(true);
    await pressKeys(m, "Meta+k");
    await waitUi(m, "return !!doc.querySelector(arguments[0])", ['[data-testid="shortcut-agent-reset"]']);
    expect(await text('[data-testid="shortcut-agent-key"]')).toBe(keys("⌘K"));
    expect(await agentOpen()).toBe(false); // ⌘K did not run while capturing

    await dispatch(m, { type: "openTab", windowId: (await state(m)).windows[0]!.id, url: "about:blank", activate: true });
    await pressKeys(m, "Meta+j");
    expect(await agentOpen()).toBe(false);
    await pressKeys(m, "Meta+k");
    expect(await waitAgent(true)).toBe(true);
    await pressKeys(m, "Meta+k");
    expect(await waitAgent(false)).toBe(false);

    await click(m, '[data-testid="settings-button"]');
    await click(m, '[data-testid="settings-nav-shortcuts"]');
    await waitUi(m, "return !!doc.querySelector(arguments[0])", ['[data-testid="shortcut-agent-reset"]']);

    await edit("agent");
    await pressKeys(m, "Meta+c");
    await waitAlert(`Réservé par ${perSystem("macOS", "le système")} ou l'édition de texte`);
    expect(await has('[data-testid="shortcut-agent-edit"]')).toBe(true); // the capture ended, binding unchanged
    expect(await text('[data-testid="shortcut-agent-key"]')).toBe(keys("⌘K"));

    await edit("agent");
    await pressKeys(m, "Meta+t");
    await waitAlert("Déjà utilisé par Barre de commande");
    expect(await text('[data-testid="shortcut-agent-key"]')).toBe(keys("⌘K"));

    await edit("agent");
    await pressKeys(m, "Escape");
    await waitUi(m, "return !!doc.querySelector(arguments[0])", ['[data-testid="shortcut-agent-edit"]']);
    expect(await text('[data-testid="shortcut-agent-key"]')).toBe(keys("⌘K"));

    await click(m, '[data-testid="shortcuts-reset-all"]');
    await waitUi(m, "return !doc.querySelector(arguments[0])", ['[data-testid="shortcut-agent-reset"]']);
    expect(await text('[data-testid="shortcut-agent-key"]')).toBe(keys("⌘J"));
  });

  it("shows the fixed shortcuts without a way to change them, and the vim switch off", async () => {
    const page = await text('[data-testid="settings-shortcuts"]');
    for (const id of ["nthTab", "nthSpace", "recentTabs"] as const) expect(page).toContain(fixedKeyLabel(id, PLATFORM, "fr"));
    expect(await inUi<number>(m, "return doc.querySelectorAll('[data-testid^=\"shortcut-\"][data-testid$=\"-edit\"]').length")).toBe(SHORTCUT_IDS.length);
    expect(await inUi<boolean>(m, "return doc.querySelector('[data-testid=\"vim-mode\"]').checked")).toBe(false);
    await click(m, '[data-testid="vim-mode"]');
    await expect.poll(async () => (await state(m)).settings.vimMode).toBe(true);
  });

  it("the vim keys' table shows only while the mode is on", async () => {
    expect(await has('[data-testid="vim-keys"]')).toBe(false);
    await click(m, '[data-testid="vim-mode"]');
    await waitUi(m, "return !!doc.querySelector(arguments[0])", ['[data-testid="vim-keys"]']);
    const table = await text('[data-testid="vim-keys"]');
    for (const heading of ["Défiler", "Naviguer", "Onglets et espaces", "Liens et recherche", "Pause"]) expect(table).toContain(heading);
    expect(table).toContain("gs");
    await click(m, '[data-testid="vim-mode"]');
    await waitUi(m, "return !doc.querySelector(arguments[0])", ['[data-testid="vim-keys"]']);
  });

  it("every label of the interface follows a remapped shortcut", async () => {
    await edit("agent");
    await pressKeys(m, "Meta+k");
    await waitUi(m, "return !!doc.querySelector(arguments[0])", ['[data-testid="shortcut-agent-reset"]']);
    expect(await inUi<string>(m, "return doc.querySelector('[data-testid=\"agent-button\"]').title")).toBe(`Agent (${keys("⌘K")})`);
  });

  it("the capture ends when the focus leaves the Settings frame", async () => {
    await edit("agent");
    await m.execute("gBrowser.selectedBrowser.focus(); return 1;");
    await waitUi(m, "return !!doc.querySelector(arguments[0])", ['[data-testid="shortcut-agent-edit"]']);
    expect(await text('[data-testid="shortcut-agent-key"]')).toBe(keys("⌘J"));
  });

  it("a remapped design shortcut reaches the design state's listeners at once", async () => {
    const STORE = "chrome://browser/content/ressac/store.sys.mjs";
    await m.execute(`return (async () => { const d = (await ChromeUtils.importESModule("${STORE}").ready).design; window.__designChanges = 0; d.onChange(() => window.__designChanges++); return 1; })();`);
    await edit("design");
    await pressKeys(m, "Meta+Shift+e");
    await waitUi(m, "return !!doc.querySelector(arguments[0])", ['[data-testid="shortcut-design-reset"]']);
    expect(await m.execute<number>("return window.__designChanges;")).toBeGreaterThan(0);
    const label = await m.execute<string>(`return (async () => (await (await ChromeUtils.importESModule("${STORE}").ready).design.state({ type: "window", windowId: window.ressacWindow.windowId })).shortcut)();`);
    expect(label).toBe(keys("⇧⌘E"));
  });

  async function waitAgent(open: boolean): Promise<boolean> {
    for (let i = 0; i < 50 && (await agentOpen()) !== open; i++) await new Promise((r) => setTimeout(r, 100));
    return agentOpen();
  }
});
