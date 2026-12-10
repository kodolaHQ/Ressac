import { afterAll } from "vitest";
import { dispatch } from "../../e2e/firefox.ts";
import { inUi, pressKeys, waitUi } from "../../e2e/ui.ts";
import { inPage, loaded, newTab } from "../page.ts";
import { packaged } from "../packaged.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/command-bar/cmdt-web-search.md: the ⌘T search on Google, as the owner is signed in there. Google's captcha
// (« /sorry ») in front of a driven browser is « Pas vérifié », never broken: nothing is clicked there.
let s: Session | undefined;
afterAll(async () => s?.close());

journey("command-bar/cmdt-web-search", "command-bar", { timeout: 10 * 60_000 }, async (ctx) => {
  if (packaged()) return "build packagé : le moteur de recherche de l'utilisateur n'est pas touché";
  s = await openSession();
  ctx.session = s;
  const { m } = s;
  await dispatch(m, { type: "chooseEngine", engine: "google" });
  const query = "marée haute saint-malo";
  await pressKeys(m, "Meta+t");
  await waitUi(m, "return doc.activeElement?.dataset.testid === 'command-input'");
  await inUi(m, `const f = doc.activeElement; f.value = arguments[0]; f.dispatchEvent(new ui.Event("input", { bubbles: true }));`, [query]);
  await waitUi(m, `return [...doc.querySelectorAll('[data-testid="command-row"][aria-selected="true"]')].some((e) => e.textContent.includes(arguments[0]))`, [query]);
  const tab = await newTab(s, () => pressKeys(m, "Enter"));
  const url = await loaded(s, tab, (u) => /^https:\/\/(www|consent)\.google\./.test(u));
  if (url.includes("/sorry")) return "Google montre son captcha à un navigateur piloté";
  if (url.includes("consent.google.")) return "Google demande son accord sur les cookies (profil sans session Google)";
  const first = await inPage<string>(s, tab, `const a = [...document.querySelectorAll("#search a[href^=http]")].find((e) => e.querySelector("h3") && !/google\\./.test(e.host)); if (!a) return ""; const href = a.href; a.click(); return href;`);
  if (!first) throw new Error("aucun résultat Google à ouvrir");
  await loaded(s, tab, (u) => !/^https:\/\/www\.google\./.test(u));
  if (await inUi<boolean>(m, `return !!doc.querySelector('[data-testid="permission-request"], [data-testid="address-request"]')`)) throw new Error("une carte d'autorisation s'est ouverte sur un résultat");
});
