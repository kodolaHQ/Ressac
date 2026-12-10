import fs from "node:fs";
import path from "node:path";
import { dispatch, state, waitFor } from "../../e2e/firefox.ts";
import { callTool } from "../../e2e/mcp.ts";
import { click, inUi, pressKeys, typeText, waitUi } from "../../e2e/ui.ts";
import { SETTINGS_SECTIONS } from "../../shared/commands.ts";
import type { Session } from "../session.ts";
import type { Rect } from "./compare.ts";
import { PAGE_TITLES } from "./fixed-data.ts";
import { screenArea } from "./screen-areas.ts";

export type Screen = { id: string; area: string; theme: "light" | "dark"; open(s: Session): Promise<void>; masks?: Rect[] };

const tid = (id: string) => `[data-testid="${id}"]`;
const CARD = tid("permission-request");
const shown = (s: Session, id: string, frame?: "agent") => waitUi(s.m, "return !!doc.querySelector(arguments[0])", [tid(id)], 15_000, frame);
const win = async (s: Session) => (await state(s.m)).windows[0]!;

/**
 * Every screen starts from the same place, whatever the screen before left: ⌘T closed, no access card, the agent panel
 * closed, the first space, on its first tab (`home`: on its home). A screen retried alone then looks the same as in the run.
 */
async function base(s: Session, on: "tab" | "home"): Promise<void> {
  const { m } = s;
  if (await inUi(m, "return !!doc.querySelector(arguments[0])", [tid("command-bar")])) {
    await pressKeys(m, "Escape");
    await waitUi(m, "return !doc.querySelector(arguments[0])", [tid("command-bar")]);
  }
  if (await inUi(m, "return !!doc.querySelector(arguments[0])", [CARD])) {
    await click(m, `${CARD} button[data-main]`);
    await waitUi(m, "return !doc.querySelector(arguments[0])", [CARD]);
  }
  let w = await win(s);
  if (w.agentPanelOpen) await dispatch(m, { type: "toggleAgentPanel", windowId: w.id });
  await waitFor(m, "return document.getElementById('ressac-agent').hidden", (v) => v === true);
  const first = (await state(m)).spaces[0]!.id;
  await dispatch(m, { type: "activateSpace", windowId: w.id, id: first });
  w = await win(s);
  if (on === "home") await dispatch(m, { type: "showBlankPage", windowId: w.id });
  else await dispatch(m, { type: "activateTab", id: w.order[first]![0]! });
  // The page shown is the one asked: its document is in front, loaded (a home screen waits on its own elements).
  if (on === "tab") await waitFor(m, "const b = gBrowser.selectedBrowser; return b.webProgress.isLoadingDocument ? null : b.contentTitle", (t) => t === PAGE_TITLES[0]);
}

async function agentPanel(s: Session, width: number): Promise<void> {
  await base(s, "tab");
  const w = await win(s);
  await dispatch(s.m, { type: "agentPanelWidth", width });
  await dispatch(s.m, { type: "toggleAgentPanel", windowId: w.id });
  await shown(s, "agent-panel", "agent");
  await waitFor(s.m, "return Math.round(document.getElementById('ressac-agent').getBoundingClientRect().width)", (v) => v === width);
}

async function settings(s: Session, section: string): Promise<void> {
  await base(s, "tab");
  await dispatch(s.m, { type: "openSettings", windowId: (await win(s)).id });
  await click(s.m, tid(`settings-nav-${section}`));
  await shown(s, `settings-${section}`);
  // Its statuses read (an account, the workshop): « Vérification… » first, then the answer, with another layout.
  await waitUi(s.m, "const t = doc.querySelector(arguments[0])?.textContent ?? ''; return !!t && !/Vérification…|Démarrage…|Chargement…/.test(t)", [tid(`settings-${section}`)], 20_000);
}

const SCREENS_ONE_THEME: Omit<Screen, "theme" | "area">[] = [
  {
    id: "home",
    async open(s) {
      await base(s, "home");
      // The tile on today with both widgets' lines (the widgets themselves stay under it, as on a new home).
      await waitUi(s.m, "const t = doc.querySelector('[data-testid=\"journee\"]')?.textContent ?? ''; return t.includes('France – Japon') && t.includes('maintenant')");
    },
  },
  {
    id: "sidebar",
    open: (s) => base(s, "tab"),
  },
  {
    id: "command-bar",
    async open(s) {
      await base(s, "tab");
      await pressKeys(s.m, "Meta+t");
      await waitUi(s.m, "return doc.activeElement?.dataset.testid === 'command-input'");
    },
  },
  {
    id: "command-bar-text",
    async open(s) {
      await base(s, "tab");
      await pressKeys(s.m, "Meta+t");
      await waitUi(s.m, "return doc.activeElement?.dataset.testid === 'command-input'");
      await typeText(s.m, "mar");
      // Every result in: the open tab, then Firefox's default bookmark (it comes in later: measured, a capture without it).
      // Found by its address: Windows' dev build names it in English (its unpacked engine cannot read res/multilocale.txt,
      // a '/' path nsLocalFileWin refuses), the packaged app in French.
      await waitUi(s.m, "const t = [...doc.querySelectorAll(arguments[0])].map((r) => r.textContent).join(); return t.includes('Marées de la semaine') && t.includes('customize-firefox')", [tid("command-row")]);
    },
  },
  { id: "agent-panel-wide", open: (s) => agentPanel(s, 480) },
  { id: "agent-panel-narrow", open: (s) => agentPanel(s, 320) },
  {
    id: "access-card",
    // The agent's composer, under the card: whether the card takes the keyboard from it in a headless window varies
    // (measured: 2 runs in 3), and its focus ring with it.
    masks: [{ x: 960, y: 768, width: 480, height: 56 }],
    async open(s) {
      await agentPanel(s, 480);
      const dataDir = s.w.dataDir;
      await waitFor(s.m, "return true", () => fs.existsSync(path.join(dataDir, "workspace", ".ressac", "mcp.json")), 20_000);
      const w = await win(s);
      const tab = w.order[(await state(s.m)).spaces[0]!.id]![0]!;
      // Left unanswered: the next screen's base() refuses it, and the call ends with it.
      callTool(dataDir, "read_tab", { id: tab }).catch(() => {});
      await waitUi(s.m, "return doc.querySelector(arguments[0])?.querySelector('button[data-main]')", [CARD], 20_000);
    },
  },
  ...SETTINGS_SECTIONS.map((section) => ({
    id: `settings-${section}`,
    // À propos: the version, and the « Nouveautés » button its width moves, change with every release.
    ...(section === "about" ? { masks: [{ x: 720, y: 160, width: 240, height: 40 }] } : {}),
    open: (s: Session) => settings(s, section),
  })),
  {
    // Last: its layer stays over the window.
    id: "welcome",
    async open(s) {
      await settings(s, "about");
      await click(s.m, tid("settings-replay-welcome"));
      await shown(s, "welcome-1");
    },
  },
];

export const SCREENS: Screen[] = (["light", "dark"] as const).flatMap((theme) =>
  SCREENS_ONE_THEME.map((sc) => {
    const area = screenArea(sc.id);
    if (!area) throw new Error(`screen ${sc.id} has no area in screen-areas.ts`);
    return { ...sc, area, theme };
  }),
);

/**
 * The window as a PNG, once the window and its UI frames have their fonts and have ended their finite animations (a
 * modal's entrance still fading in otherwise: measured, ⌘T captured as a bare veil). A looping one never ends: left out.
 */
export async function capture(s: Session, file: string): Promise<Buffer> {
  await s.m.execute(`return (async () => {
    for (const doc of [document, ...[...document.querySelectorAll("iframe")].map((f) => f.contentDocument).filter(Boolean)]) {
      await doc.fonts.ready;
      await Promise.all(doc.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {})));
    }
    return true;
  })()`);
  const png = Buffer.from((await s.m.command<{ value: string }>("WebDriver:TakeScreenshot", { full: false, hash: false })).value, "base64");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png);
  return png;
}
