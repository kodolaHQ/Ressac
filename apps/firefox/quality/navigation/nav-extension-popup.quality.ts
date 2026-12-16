import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, expect } from "vitest";
import { waitFor } from "../../e2e/firefox.ts";
import { click, waitUi } from "../../e2e/ui.ts";
import { openPage } from "../page.ts";
import { packaged } from "../packaged.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/navigation/nav-extension-popup.md: the real uBlock Origin from addons.mozilla.org, in the throwaway profile.
// Never in the packaged pass: its profile is the dedicated user's own.
let s: Session | undefined;
let dir: string | undefined;
afterAll(async () => {
  await s?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const ID = "uBlock0@raymondhill.net";
const BTN = `[data-testid="extensions-bar"] [data-testid="action-extension"][data-id="${ID}"]`;
const POPUP = `document.querySelector("browser.webextension-popup-browser")`;

journey("navigation/nav-extension-popup", "navigation", { timeout: 15 * 60_000 }, async (ctx) => {
  if (packaged()) return "build packagé : rien n'est installé chez l'utilisateur";
  dir = await mkdtemp(path.join(os.tmpdir(), "ressac-quality-addon-"));
  const xpi = path.join(dir, "ublock.xpi");
  const r = await fetch("https://addons.mozilla.org/firefox/downloads/latest/ublock-origin/latest.xpi").catch(() => undefined);
  if (!r?.ok) return "addons.mozilla.org ne répond pas";
  writeFileSync(xpi, Buffer.from(await r.arrayBuffer()));
  s = await openSession();
  ctx.session = s;
  const { m } = s;
  await m.execute("Services.prefs.setStringPref('ressac.extensions.pinned', arguments[0])", [JSON.stringify([ID])]);
  await m.command("Addon:Install", { path: xpi, temporary: false });

  await openPage(s, "https://fr.wikipedia.org/wiki/Mascaret");
  await waitUi(m, `const b = doc.querySelector(arguments[0]); return !!b && !b.disabled && !b.classList.contains("stopped")`, [BTN], 30_000);
  await click(m, BTN);
  await waitFor(m, `return ${POPUP}?.closest("panel")?.state`, (v) => v === "open", 20_000);
  // Its content drawn, not a black frame: several colours in what the popup paints.
  const colours = () =>
    m.execute<number>(
      `return (async () => {
         const b = ${POPUP}, wg = b?.browsingContext?.currentWindowGlobal;
         if (!wg || b.clientWidth < 50) return 0;
         const image = await wg.drawSnapshot(new DOMRect(0, 0, b.clientWidth, b.clientHeight), 1, "rgb(255,255,255)");
         const c = new OffscreenCanvas(image.width, image.height), g = c.getContext("2d");
         g.drawImage(image, 0, 0);
         const d = g.getImageData(0, 0, c.width, c.height).data, seen = new Set();
         for (let i = 0; i < d.length; i += 4 * 7) seen.add((d[i] >> 4) + "," + (d[i + 1] >> 4) + "," + (d[i + 2] >> 4));
         return seen.size;
       })();`,
    );
  await expect.poll(colours, { timeout: 20_000, message: "la fenêtre de l'extension reste vide" }).toBeGreaterThan(3);
  await m.execute(`${POPUP}.closest("panel").hidePopup()`);

  // A bank's public home page: the extension is stopped there.
  await openPage(s, "https://www.labanquepostale.fr/");
  await waitUi(
    m,
    `const b = doc.querySelector(arguments[0]);
     return !!b && b.classList.contains("stopped") && !b.querySelector(".badge") && b.title.startsWith("uBlock Origin est arrêtée sur ce site sensible. Pour l'autoriser : Gérer les extensions ›");`,
    [BTN],
    30_000,
  );
});
