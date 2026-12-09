import { afterAll } from "vitest";
import { dispatch, state, waitFor } from "../../e2e/firefox.ts";
import { perSystem } from "../../e2e/platform.ts";
import { click, inUi, pressKeys, typeText, waitUi } from "../../e2e/ui.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/command-bar/cmdt-open-and-find.md on fixed data: local pages stand for Wikipedia and GitHub, Firefox's
// default bookmark for an imported one (never a real site: the fixed profile has no web).
let s: Session | undefined;
afterAll(async () => s?.close());

const ROW = '[data-testid="command-row"]';
const KEY = perSystem("Meta+t", "Control+t");

/** ⌘T, typed text, then the section title above the first row whose label holds `label`, once it shows. */
async function search(text: string, label: string): Promise<{ section: string; badge: string; icon: boolean }> {
  const { m } = s!;
  await pressKeys(m, KEY);
  await waitUi(m, "return doc.activeElement?.dataset.testid === 'command-input'").catch(() => {
    throw new Error(`${perSystem("⌘T", "Ctrl+T")} n'ouvre pas la barre de commande`);
  });
  await typeText(m, text);
  return waitUi<{ section: string; badge: string; icon: boolean }>(
    m,
    `const rows = [...doc.querySelectorAll('[data-testid="command-section"], ${ROW}')];
     let section = "";
     for (const r of rows) {
       if (r.dataset.testid === "command-section") section = r.textContent.trim();
       else if (r.querySelector(".label")?.textContent.includes(arguments[0])) return { section, badge: r.querySelector(".tag")?.textContent.trim() ?? "", icon: !!r.querySelector(".pictogram img, .pictogram svg") };
     }
     return null;`,
    [label],
    15_000,
  ).catch(async () => {
    throw new Error(`« ${text} » ne trouve pas « ${label} » ; résultats : ${await inUi<string>(m, `return [...doc.querySelectorAll('${ROW}')].map((r) => r.textContent.trim()).join(" | ")`)}`);
  });
}

journey("command-bar/cmdt-open-and-find", "command-bar", { timeout: 5 * 60_000 }, async (ctx) => {
  s = await openSession({ fixedData: true });
  ctx.session = s;
  const { m } = s;
  const st = await state(m);
  const win = st.windows[0]!;
  const space = st.spaces[0]!.id;
  const [first, , third] = win.order[space]!;
  await dispatch(m, { type: "activateTab", id: first! });
  // A page in the history only: « Liste de courses » visited, then its tab closed.
  await dispatch(m, { type: "closeTab", id: third! });
  const tabCount = Object.keys((await state(m)).tabs).length;

  // An open tab: Enter switches to it, no new tab.
  const open = await search("marées", "Marées de la semaine");
  if (open.section !== "Onglets ouverts") throw new Error(`« Marées de la semaine » sous « ${open.section} », pas « Onglets ouverts »`);
  if (!open.icon) throw new Error("la ligne de l'onglet ouvert n'a pas d'icône");
  // « Choisir la ligne » as a person does: arrow down to it.
  for (let i = 0; !(await inUi<boolean>(m, `return !!doc.querySelector('${ROW}[aria-selected="true"]')?.textContent.includes("Marées de la semaine")`)); i++) {
    if (i === 12) throw new Error("les flèches n'atteignent pas la ligne de l'onglet ouvert");
    await pressKeys(m, "ArrowDown");
  }
  await pressKeys(m, "Enter");
  await waitFor(m, "const b = gBrowser.selectedBrowser; return b.webProgress.isLoadingDocument ? null : b.contentTitle", (t) => t === "Marées de la semaine").catch(() => {
    throw new Error("Entrée sur l'onglet ouvert n'y passe pas");
  });
  if (Object.keys((await state(m)).tabs).length !== tabCount) throw new Error("Entrée sur un onglet ouvert a ouvert un nouvel onglet");

  // A page of the history: a click opens it.
  const past = await search("courses", "Liste de courses");
  if (past.section !== "Historique") throw new Error(`« Liste de courses » sous « ${past.section} », pas « Historique »`);
  await click(m, ROW, { text: "Liste de courses" });
  await waitFor(m, "const b = gBrowser.selectedBrowser; return b.webProgress.isLoadingDocument ? null : b.contentTitle", (t) => t === "Liste de courses").catch(() => {
    throw new Error("la ligne d'historique n'ouvre pas sa page");
  });

  // A bookmark: under « Favoris », badge « Favori » (not opened: it is on the real web).
  const mark = await search("personnaliser", "Personnaliser Firefox");
  if (mark.section !== "Favoris" || mark.badge !== "Favori") throw new Error(`le favori est sous « ${mark.section} », badge « ${mark.badge} »`);
  await pressKeys(m, "Escape");
});
