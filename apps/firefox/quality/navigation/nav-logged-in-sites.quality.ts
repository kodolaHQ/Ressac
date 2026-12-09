import { afterAll } from "vitest";
import { dispatch, state, waitFor } from "../../e2e/firefox.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/navigation/nav-logged-in-sites.md, on GitHub only (the owner's first wave: one logged-in site). Read only:
// the home page is opened and its account meta read, nothing clicked, no screenshot on success (the dashboard is his).
// Not checked here: Google search and YouTube.
let s: Session | undefined;
afterAll(async () => s?.close());

/** The page's account, read in the tab's own content: GitHub names the signed-in user in <meta name="user-login">. */
async function githubLogin(s: Session, tabId: string): Promise<{ login: string; url: string; text: string }> {
  const { m } = s;
  const handle = await m.execute<string>(
    `const t = gBrowser.tabs.find((t) => t.getAttribute("ressac-tab-id") === arguments[0]);
     if (!t) throw new Error("onglet " + arguments[0] + " absent de la fenêtre pilotée");
     return ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs").NavigableManager.getIdForBrowser(t.linkedBrowser);`,
    [tabId],
  );
  const chrome = await m.command<{ value: string }>("WebDriver:GetWindowHandle", {});
  await m.command("WebDriver:SwitchToWindow", { handle, focus: false });
  await m.setContext("content");
  try {
    return await m.execute(`return { login: document.querySelector('meta[name="user-login"]')?.content ?? "", url: location.href, text: document.body?.innerText.slice(0, 2000) ?? "" };`);
  } finally {
    await m.setContext("chrome");
    await m.command("WebDriver:SwitchToWindow", { handle: chrome.value, focus: false });
  }
}

journey("navigation/nav-logged-in-sites", "navigation", { timeout: 20 * 60_000, tier: "release" }, async (ctx) => {
  s = await openSession();
  ctx.session = s;
  if (!s.cookies) return "pas de cookies du propriétaire";
  // The copy's GitHub session (`logged_in=yes`, not a secret): without it the owner is signed out of GitHub, not a Ressac fault.
  const { m } = s;
  const signedIn = await m.execute<boolean>(`return Services.cookies.getCookiesFromHost("github.com", {}).some((c) => c.name === "logged_in" && c.value === "yes");`);
  if (!signedIn) return "pas de cookies du propriétaire (GitHub déconnecté dans son profil)";
  // The driven window and a tab of its own: a restored session (packaged, the user's real profile) has other windows and
  // maybe a GitHub tab already, which this window's gBrowser does not hold.
  const windowId = await m.execute<string>("return window.ressacWindow.windowId");
  const before = new Set(Object.keys((await state(m)).tabs));
  const opened = await dispatch(m, { type: "openTab", windowId, url: "https://github.com/" });
  const tabId = Object.values(opened.tabs).find((t) => !before.has(t.id))?.id;
  try {
    if (!tabId) throw new Error("l'onglet GitHub ne s'est pas ouvert");
    await waitFor(
      m,
      `const b = gBrowser.tabs.find((t) => t.getAttribute("ressac-tab-id") === ${JSON.stringify(tabId)})?.linkedBrowser; return !b || b.webProgress.isLoadingDocument ? null : b.currentURI.spec`,
      (u: string | null) => /^https:\/\/github\.com\//.test(u ?? ""),
      60_000,
    );
    const page = await githubLogin(s, tabId);
    if (/unsupported browser|navigateur non pris en charge/i.test(page.text)) return "site refuse un navigateur piloté";
    // The copied cookie says signed in but GitHub shows the public page: the owner's session expired server side.
    if (!page.login) return "session du propriétaire expirée";
  } finally {
    // Never the owner's dashboard in a screenshot (the failure one included): a blank page in front.
    await dispatch(m, { type: "showBlankPage", windowId }).catch(() => {});
    // The user's real session (packaged) keeps no tab of the run.
    if (tabId) await dispatch(m, { type: "closeTab", id: tabId }).catch(() => {});
  }
});
