import { expect, test } from "vitest";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { freeReservedFolders, giveGrant, approveReads, readGrants, readReads, readHome, readData, readWidgetState, spacePaths, writeData, writeWidgetState } from "../../src/index.js";
import { tempFolder } from "../helpers/temp.js";

const declaration = (o: object = {}) => ({ name: "Mes mails", sizes: { min: { w: 2, h: 2 }, max: { w: 6, h: 6 }, default: { w: 4, h: 3 } }, harvest: { minutes: 30 }, sources: { account: ["mail.google.com"], public: [] }, ...o });

/** A 0.1.29 home: the agent's own `mails` widget (no builtin), with its data, state, grant, reads and place. */
async function home029() {
  const root = await tempFolder();
  const c = spacePaths(join(root, "workspace"));
  const widgetsFolder = join(root, "widgets");
  await mkdir(join(c.widgets, "mails"), { recursive: true });
  await writeFile(join(c.widgets, "mails", "widget.json"), JSON.stringify(declaration()));
  await writeFile(join(c.widgets, "mails", "harvest.mjs"), "export default () => ({ n: 1 })");
  await writeData(widgetsFolder, "mails", { n: 3 });
  await writeWidgetState(widgetsFolder, "mails", { status: "ok", lastUpdate: "2026-11-27T08:00:00.000Z", lastAttempt: null });
  await giveGrant(widgetsFolder, "mails", { domains: ["mail.google.com"], public: [], profile: "perso" });
  await approveReads(widgetsFolder, "mails", { public: [], web: false, code: "abc" });
  await writeFile(c.layout, JSON.stringify({ version: 3, widgets: [{ id: "mails", x: 0, y: 0, w: 333, h: 270 }] }));
  return { c, widgetsFolder };
}

test("a 0.1.29 agent widget in mails/ moves to mails-2 with its data, state, grant, reads and place", async () => {
  const { c, widgetsFolder } = await home029();
  expect((await readHome(c, widgetsFolder)).widgets.find((w) => w.id === "mails")).toHaveProperty("error");
  expect(await freeReservedFolders(c, widgetsFolder)).toEqual(["mails-2"]);
  expect(existsSync(join(c.widgets, "mails"))).toBe(false);
  const w = (await readHome(c, widgetsFolder)).widgets.find((x) => x.id === "mails-2")!;
  expect(w).not.toHaveProperty("error");
  expect(await readData(widgetsFolder, "mails-2")).toEqual({ n: 3 });
  expect((await readWidgetState(widgetsFolder, "mails-2")).lastUpdate).toBe("2026-11-27T08:00:00.000Z");
  expect(Object.keys(await readGrants(widgetsFolder))).toEqual(["mails-2"]);
  expect((await readReads(widgetsFolder))["mails-2"]).toEqual({ public: [], web: false, code: "abc" });
  expect(JSON.parse(await readFile(c.layout, "utf8")).widgets.map((p: { id: string }) => p.id)).toEqual(["mails-2"]);
  // Run again (every start): nothing left to move.
  expect(await freeReservedFolders(c, widgetsFolder)).toEqual([]);
});

test("the built-in stays; a taken -2 gives -3; an unparseable widget.json is left as is", async () => {
  const { c, widgetsFolder } = await home029();
  await mkdir(join(c.widgets, "mails-2"));
  await mkdir(join(c.widgets, "agenda"));
  await writeFile(join(c.widgets, "agenda", "widget.json"), JSON.stringify(declaration({ builtin: "agenda", harvest: undefined, sources: { account: [], public: [] } })));
  await mkdir(join(c.widgets, "journee"));
  await writeFile(join(c.widgets, "journee", "widget.json"), "{ abîmé");
  expect(await freeReservedFolders(c, widgetsFolder)).toEqual(["mails-3"]);
  expect(existsSync(join(c.widgets, "agenda", "widget.json"))).toBe(true);
  expect(existsSync(join(c.widgets, "journee", "widget.json"))).toBe(true);
});

test("a move cut by a crash is finished at the next start", async () => {
  for (const cut of ["after the journal", "after the space rename"]) {
    const { c, widgetsFolder } = await home029();
    // What the cut run left: its journal, and maybe the space's folder already moved.
    await writeFile(join(widgetsFolder, ".moving-mails"), "mails-2");
    if (cut === "after the space rename") await rename(join(c.widgets, "mails"), join(c.widgets, "mails-2"));
    expect(await freeReservedFolders(c, widgetsFolder), cut).toEqual(["mails-2"]);
    expect(existsSync(join(c.widgets, "mails")), cut).toBe(false);
    expect(await readData(widgetsFolder, "mails-2"), cut).toEqual({ n: 3 });
    expect(existsSync(join(widgetsFolder, "mails")), cut).toBe(false);
    expect(Object.keys(await readGrants(widgetsFolder)), cut).toEqual(["mails-2"]);
    expect(Object.keys(await readReads(widgetsFolder)), cut).toEqual(["mails-2"]);
    expect(JSON.parse(await readFile(c.layout, "utf8")).widgets.map((p: { id: string }) => p.id), cut).toEqual(["mails-2"]);
    expect(existsSync(join(widgetsFolder, ".moving-mails")), cut).toBe(false);
    expect(await freeReservedFolders(c, widgetsFolder), cut).toEqual([]);
  }
});

test("a stale journal whose space move never happened leaves the built-in that came since alone", async () => {
  const { c, widgetsFolder } = await home029();
  // A run that failed before its space rename left its journal; the folder is now the shipped Mails.
  await writeFile(join(widgetsFolder, ".moving-mails"), "mails-2");
  await writeFile(join(c.widgets, "mails", "widget.json"), JSON.stringify(declaration({ builtin: "mails", harvest: undefined, sources: { account: [], public: [] } })));
  expect(await freeReservedFolders(c, widgetsFolder)).toEqual([]);
  expect(existsSync(join(widgetsFolder, "mails"))).toBe(true);
  expect(Object.keys(await readGrants(widgetsFolder))).toEqual(["mails"]);
  expect(existsSync(join(widgetsFolder, ".moving-mails"))).toBe(false);
});

test("an agent widget in flux/ or meteo-ressac/ moves to <id>-2 with its state and place", async () => {
  const root = await tempFolder();
  const c = spacePaths(join(root, "workspace"));
  const widgetsFolder = join(root, "widgets");
  for (const id of ["flux", "meteo-ressac"]) {
    await mkdir(join(c.widgets, id), { recursive: true });
    await writeFile(join(c.widgets, id, "widget.json"), JSON.stringify(declaration({ sources: { account: [], public: ["a.test"] } })));
    await writeWidgetState(widgetsFolder, id, { status: "ok", lastUpdate: "2026-11-27T08:00:00.000Z", lastAttempt: null });
  }
  await writeFile(c.layout, JSON.stringify({ version: 3, widgets: [{ id: "flux", x: 0, y: 0, w: 333, h: 270 }, { id: "meteo-ressac", x: 340, y: 0, w: 333, h: 270 }] }));
  expect((await freeReservedFolders(c, widgetsFolder)).sort()).toEqual(["flux-2", "meteo-ressac-2"]);
  const home = await readHome(c, widgetsFolder);
  for (const id of ["flux", "meteo-ressac"]) {
    expect(existsSync(join(c.widgets, id)), id).toBe(false);
    expect(home.widgets.find((w) => w.id === `${id}-2`), id).not.toHaveProperty("error");
    expect((await readWidgetState(widgetsFolder, `${id}-2`)).lastUpdate, id).toBe("2026-11-27T08:00:00.000Z");
  }
  expect(JSON.parse(await readFile(c.layout, "utf8")).widgets.map((p: { id: string }) => p.id)).toEqual(["flux-2", "meteo-ressac-2"]);
});
