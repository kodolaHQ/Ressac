import { afterAll, expect } from "vitest";
import { state } from "../../e2e/firefox.ts";
import { center, trustedMouse } from "../../e2e/design.ts";
import { click, inUi, pressKeys, typeText, waitUi } from "../../e2e/ui.ts";
import { loaded, newTab } from "../page.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/navigation/nav-open-address.md, on the real Wikipédia.
let s: Session | undefined;
afterAll(async () => s?.close());

journey("navigation/nav-open-address", "navigation", { timeout: 10 * 60_000 }, async (ctx) => {
  s = await openSession();
  ctx.session = s;
  const { m } = s;
  await pressKeys(m, "Meta+t");
  await waitUi(m, "return doc.activeElement?.dataset.testid === 'command-input'");
  expect(await inUi(m, "return doc.activeElement.placeholder")).toBe("Rechercher ou saisir une adresse");
  await typeText(m, "fr.wikipedia.org");
  const tab = await newTab(s, () => pressKeys(m, "Enter"));
  const home = await loaded(s, tab, (u) => u.startsWith("https://fr.wikipedia.org/wiki/"));
  // First of the space's list, titled, with the site's own icon.
  await waitUi(m, `const t = doc.querySelector('[data-testid="tab-' + arguments[0] + '"]'); return !!t && /Wikip/.test(t.textContent) && !!t.querySelector("img")`, [tab], 30_000);
  const win = (await state(m)).windows[0]!;
  expect(win.active[win.activeSpace]).toBe(tab);
  expect((await state(m)).tabs[tab]!.security).toBe("secure");
  expect(await inUi(m, `return doc.querySelector('[data-testid="address-connection"]')?.getAttribute("aria-label") ?? doc.querySelector('[data-testid="address-connection"]')?.title ?? ""`)).toContain("Connexion sécurisée");

  const count = Object.keys((await state(m)).tabs).length;
  // A trusted click: Firefox's « back » skips a page nobody touched.
  const B = "gBrowser.selectedBrowser";
  await trustedMouse(m, B, await center(m, B, '#mw-content-text p a[href*="fr.wikipedia.org/wiki/"]'));
  await loaded(s, tab, (u) => u !== home && u.startsWith("https://fr.wikipedia.org/wiki/"));
  expect(Object.keys((await state(m)).tabs).length).toBe(count);
  await click(m, '[aria-label="Reculer"]');
  await loaded(s, tab, (u) => u === home);
});
