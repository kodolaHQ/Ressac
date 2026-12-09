import fs from "node:fs";
import path from "node:path";
import { afterAll } from "vitest";
import { state } from "../../e2e/firefox.ts";
import { click, inUi, waitUi } from "../../e2e/ui.ts";
import { RELEASE_NOTES } from "../../shared/release-notes.ts";
import { journey } from "../results.ts";
import { APP } from "../paths.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/settings/settings-about.md, reached as the owner asked: from the app menu's « À propos de Ressac » (its
// command, as e2e/menus.e2e.ts sends it: headless has no menu bar to click; the real bar is e2e/app-menu-native.e2e.ts).
// Fixed data: nothing here needs an account or the machine.
// Not checked: « Mise à jour » (the dev build has no update feed, the row is hidden), the narrow window.
let s: Session | undefined;
afterAll(async () => s?.close());

const text = (id: string) => inUi<string>(s!.m, "return doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ').trim() ?? ''", [`[data-testid="${id}"]`]);

journey("settings/settings-about", "settings", { timeout: 5 * 60_000 }, async (ctx) => {
  s = await openSession({ fixedData: true });
  ctx.session = s;
  const { m } = s;
  await m.execute(
    `const win = [...Services.wm.getEnumerator("navigator:browser")].find((w) => w.document.documentElement.hasAttribute("ressac-main"));
     const ev = win.document.createEvent("XULCommandEvent");
     ev.initCommandEvent("command", true, true, win, 0, false, false, false, false, 0, null, 0);
     win.document.getElementById("aboutName").dispatchEvent(ev);`,
  );
  await waitUi(m, `return doc.querySelector('[data-testid="settings-nav-about"]')?.getAttribute("aria-current") === "page" && !!doc.querySelector('[data-testid="app-version"]')?.textContent`).catch(() => {
    throw new Error("« À propos de Ressac » n'a pas ouvert Réglages › À propos");
  });
  // Ressac's own Réglages in a tab, never Firefox's About window.
  const tabs = Object.values((await state(m)).tabs).map((t) => t.url);
  if (!tabs.includes("ressac://settings")) throw new Error(`pas d'onglet Réglages (onglets : ${tabs.join(", ")})`);
  // A « must not happen » check: Firefox's About window would open from the same command, possibly after Réglages showed,
  // so it is watched for a short window started once Réglages is up (the last thing the command does).
  for (const end = Date.now() + 2000; Date.now() < end; await new Promise((r) => setTimeout(r, 200)))
    if (await m.execute<boolean>(`return [...Services.wm.getEnumerator(null)].some((w) => /aboutDialog/.test(w.location.href));`)) throw new Error("la fenêtre « À propos de Firefox » s'est ouverte");

  const version = JSON.parse(fs.readFileSync(path.join(APP, "package.json"), "utf8")).version;
  const problems: string[] = [];
  const shown = await text("app-version");
  if (shown !== `Ressac ${version}`) problems.push(`« Version » montre « ${shown} », attendu « Ressac ${version} »`);
  const about = await text("settings-about");
  for (const label of ["Version", "Nouveautés", "Revoir l'accueil", "Réglages avancés du navigateur"]) if (!about.includes(label)) problems.push(`« ${label} » absent`);
  if (/Mozilla Foundation|Firefox est conçu par/.test(about)) problems.push("des textes de Mozilla dans À propos");
  const credits = await text("settings-credits");
  if (!credits.includes("Ressac est construit sur Firefox de Mozilla et partage sa licence, la MPL 2.0.")) problems.push(`« Crédits » inattendus : ${credits.slice(0, 120)}`);
  if (problems.length) throw new Error(problems.join(" ; "));

  // « Nouveautés » opens the newest version's page.
  await click(m, '[data-testid="settings-release-notes"]');
  const top = RELEASE_NOTES[0]!;
  await waitUi(m, "const t = doc.querySelector('[data-testid=\"release-notes\"]')?.textContent.replace(/\\s+/g, ' ') ?? ''; return t.includes('Nouveautés') && t.includes(arguments[0])", [top.items[0]!.slice(0, 60)]).catch(() => {
    throw new Error(`« Nouveautés » ne montre pas la version ${top.version} en tête`);
  });
});
