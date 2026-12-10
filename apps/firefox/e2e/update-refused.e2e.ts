import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import pkg from "../package.json";
import { state, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import { click } from "./ui";

// Firefox's real updater, in a copy of the dev app (whose own policy disables it) pointed at a local feed.
let w: LaunchedRessac | undefined;
let server: http.Server | undefined;
let dir: string | undefined;
afterEach(async () => {
  await w?.close();
  server?.closeAllConnections();
  server?.close();
  if (dir) {
    // The updater's folder follows the app's path.
    await rm(join(homedir(), "Library/Caches/Mozilla/updates", dir), { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
  w = server = dir = undefined;
});

it.skipIf(process.platform !== "darwin")("after a refused update, « Rechercher une mise à jour » finds the next one", { timeout: 120_000 }, async () => {
  dir = await mkdtemp(join(tmpdir(), "ressac-updater-"));
  const app = join(dir, "Ressac.app");
  await cp(resolve(import.meta.dirname, "../engine/obj-aarch64-apple-darwin/dist/Ressac.app"), app, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  // The same version, another build: what an unpublished build meets.
  let offered = pkg.version;
  const asked: string[] = [];
  server = http.createServer((req, res) => {
    const url = req.url!;
    asked.push(url);
    if (url.startsWith("/mar/")) {
      // A download that never ends.
      res.writeHead(200, { "Content-Length": 50_000_000 }).write(Buffer.alloc(1000));
      return;
    }
    const patch = `<patch type="complete" URL="http://${req.headers.host}/mar/${offered}" hashFunction="sha512" hashValue="${"0".repeat(128)}" size="50000000"/>`;
    res.writeHead(200, { "Content-Type": "text/xml" }).end(
      `<?xml version="1.0"?><updates><update type="minor" displayVersion="${offered}" appVersion="999.0" platformVersion="999.0" buildID="20991231000000">${patch}</update></updates>`,
    );
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const feed = `http://127.0.0.1:${(server.address() as AddressInfo).port}/update.xml`;
  await writeFile(join(app, "Contents/Resources/distribution/policies.json"), JSON.stringify({ policies: { AppUpdateURL: feed } }));
  // Marionette turns updates off through this pref.
  w = await launchRessac({ app, prefs: { "app.update.disabledForTesting": false } });
  const m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  const checks = () => asked.filter((u) => u.startsWith("/update.xml")).length;
  const press = () => click(m, '[data-testid="update-check"]');
  const update = async () => (await state(m)).update;

  await click(m, '[data-testid="settings-button"]');
  await click(m, '[data-testid="settings-nav-about"]');
  await expect.poll(checks).toBeGreaterThan(0);
  await expect.poll(update).toMatchObject({ phase: "idle" });
  // Each press asks the feed again, and the refused version is not even downloaded.
  const before = checks();
  await press();
  await expect.poll(checks).toBeGreaterThan(before);
  await expect.poll(update).toMatchObject({ phase: "idle" });
  // Long enough for a download to start, once the check is over.
  await new Promise((r) => setTimeout(r, 500));
  expect(asked.filter((u) => u.startsWith("/mar/"))).toEqual([]);

  // Firefox's own timer does download it: the next press drops it, and the button still works.
  await m.execute(`return (async () => {
    const checker = Cc["@mozilla.org/updates/update-checker;1"].getService(Ci.nsIUpdateChecker);
    const aus = Cc["@mozilla.org/updates/update-service;1"].getService(Ci.nsIApplicationUpdateService);
    const { updates } = await checker.checkForUpdates(checker.BACKGROUND_CHECK).result;
    await aus.downloadUpdate(updates[0], true);
  })()`);
  await expect.poll(() => asked).toContain(`/mar/${pkg.version}`);
  await press();
  await expect.poll(() => m.execute(`const a = Cc["@mozilla.org/updates/update-service;1"].getService(Ci.nsIApplicationUpdateService); return a.getStateName(a.currentState)`)).toBe("STATE_IDLE");
  await expect.poll(update).toMatchObject({ phase: "idle" });

  // Automatic updates off: nothing downloads and the button stays.
  offered = "99.0.0";
  await m.execute(`Services.prefs.setBoolPref("app.update.auto", false)`);
  const off = checks();
  await press();
  await expect.poll(checks).toBeGreaterThan(off);
  await expect.poll(update).toMatchObject({ phase: "idle" });
  await m.execute(`Services.prefs.setBoolPref("app.update.auto", true)`);

  await press();
  await expect.poll(update).toMatchObject({ phase: "downloading", version: "99.0.0" });
});
