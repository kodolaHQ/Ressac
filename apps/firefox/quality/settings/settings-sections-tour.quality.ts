import { afterAll } from "vitest";
import { state } from "../../e2e/firefox.ts";
import { perSystem } from "../../e2e/platform.ts";
import { click, inUi, pressKeys, waitUi } from "../../e2e/ui.ts";
import { SETTINGS_SECTIONS } from "../../shared/commands.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/settings/settings-sections-tour.md on fixed data (AI and lab on, the e2e fake tools: no account touched).
// Every section is visited even after a failure; the reason names each section that failed.
// Not checked: the tour again at the window's minimum width (the card's step 3).
let s: Session | undefined;
afterAll(async () => s?.close());

const TITLES: Record<(typeof SETTINGS_SECTIONS)[number], string> = {
  general: "Général",
  agent: "Agent",
  ai: "IA locale",
  workshop: "Atelier",
  shortcuts: "Raccourcis",
  privacy: "Confidentialité",
  passport: "Passeport",
  passwords: "Mots de passe",
  connections: "Connexions",
  data: "Données",
  sync: "Synchronisation",
  about: "À propos",
};

journey("settings/settings-sections-tour", "settings", { timeout: 5 * 60_000 }, async (ctx) => {
  s = await openSession({ fixedData: true });
  ctx.session = s;
  const { m } = s;
  await pressKeys(m, perSystem("Meta+,", "Control+,"));
  await waitUi(m, "return !!doc.querySelector('[data-testid=\"settings-nav-general\"]')").catch(() => {
    throw new Error(`${perSystem("⌘,", "Ctrl+,")} n'a pas ouvert les Réglages`);
  });
  const urls = Object.values((await state(m)).tabs).map((t) => t.url);
  if (!urls.includes("ressac://settings")) throw new Error(`les Réglages ouverts ne sont pas ceux de Ressac (onglets : ${urls.join(", ")})`);
  const failures: string[] = [];
  for (const section of SETTINGS_SECTIONS) {
    const title = TITLES[section];
    try {
      await click(m, `[data-testid="settings-nav-${section}"]`);
      // Shown, and its statuses read (an account, the workshop): « Vérification… » first.
      await waitUi(
        m,
        "const el = doc.querySelector(arguments[0]); const t = el?.textContent ?? ''; return !!t && el.getAttribute('aria-label') === arguments[1] && !/Vérification…|Démarrage…|Chargement…/.test(t)",
        [`[data-testid="settings-${section}"]`, title],
        20_000,
      ).catch(() => {
        throw new Error("ne s'affiche pas (ou reste en chargement)");
      });
      const r = await inUi<{ error: string | null; overflow: string[] }>(
        m,
        `const sec = doc.querySelector(arguments[0]);
         const error = /Erreur :|L'agent ne répond pas/.exec(sec.textContent)?.[0] ?? null;
         // A field or button wider than its card (or than the section when it has no card).
         const overflow = [...sec.querySelectorAll("input, select, button, textarea")].filter((e) => {
           const box = (e.closest(".group") ?? sec).getBoundingClientRect();
           const r = e.getBoundingClientRect();
           return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1);
         }).map((e) => (e.textContent.trim() || e.getAttribute("aria-label") || e.dataset.testid || e.tagName).slice(0, 40));
         return { error, overflow };`,
        [`[data-testid="settings-${section}"]`],
      );
      if (r.error) throw new Error(`affiche « ${r.error} »`);
      if (r.overflow.length) throw new Error(`déborde de sa carte : ${r.overflow.join(", ")}`);
    } catch (e) {
      failures.push(`« ${title} » ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failures.length) throw new Error(failures.join(" ; "));
});
