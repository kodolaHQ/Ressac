import { expect, test } from "vitest";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { spacePaths } from "../../src/paths.js";
import { readFreeLayout, readHome, readOneWidget } from "../../src/home/read.js";
import { RESUME_MAX_BYTES } from "../../src/home/resume.js";
import { tempFolder } from "../helpers/temp.js";
import { DEFAULT_TEMPLATES } from "../../src/workspace/initialize.js";
import { declarationWidget, writeWidget } from "../helpers/home.js";

async function space() {
  const c = spacePaths(await tempFolder());
  await mkdir(c.widgets, { recursive: true });
  const widgetsFolder = await tempFolder();
  return { c, widgetsFolder: widgetsFolder };
}

test("reads the widgets of the home folder, sorted", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "b");
  await writeWidget(c, "a");
  expect((await readHome(c, widgetsFolder)).widgets.map((w) => w.id)).toEqual(["a", "b"]);
});

test("an invalid widget.json gives a WidgetLu in error without preventing the others", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "casse", "{ pas du json");
  await writeWidget(c, "faux", { name: "", sizes: {} });
  await writeWidget(c, "compte-sans-publiques", declarationWidget(undefined, { sources: { account: ["x.test"], public: [] } }));
  await writeWidget(c, "ok");
  const { widgets } = await readHome(c, widgetsFolder);
  const broken = widgets.find((w) => w.id === "casse")!;
  expect("error" in broken && broken.error).toContain("widget.json");
  expect("error" in widgets.find((w) => w.id === "faux")!).toBe(true);
  const account = widgets.find((w) => w.id === "compte-sans-publiques")!;
  expect("declaration" in account && account.declaration.sources).toEqual({ account: ["x.test"], public: [], web: false });
  expect("declaration" in widgets.find((w) => w.id === "ok")!).toBe(true);
});

test("the data and the state come from widgetsFolder, never from the space", async () => {
  const { c, widgetsFolder } = await space();
  const state = { status: "error", lastUpdate: null, lastAttempt: "2026-10-28T07:00:00.000Z", error: "boum" };
  await writeWidget(c, "w", declarationWidget(), { "data.json": '{"piege":true}', "state.json": JSON.stringify({ ...state, error: "piège" }) });
  const w0 = (await readHome(c, widgetsFolder)).widgets[0]!;
  expect("data" in w0 && w0.data).toBeNull();
  expect("state" in w0 && w0.state).toEqual({ status: "ok", lastUpdate: null, lastAttempt: null });
  await mkdir(join(widgetsFolder, "w"), { recursive: true });
  await writeFile(join(widgetsFolder, "w", "data.json"), '{"n":1}');
  await writeFile(join(widgetsFolder, "w", "state.json"), JSON.stringify(state));
  const w1 = (await readHome(c, widgetsFolder)).widgets[0]!;
  expect("data" in w1 && w1.data).toEqual({ n: 1 });
  expect("state" in w1 && w1.state).toEqual(state);
});

test("readHome without data leaves data.json unread, the state still read", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "w");
  await mkdir(join(widgetsFolder, "w"), { recursive: true });
  await writeFile(join(widgetsFolder, "w", "data.json"), '{"n":1}');
  const w = (await readHome(c, widgetsFolder, "en", false)).widgets[0]!;
  expect("data" in w && w.data).toBeNull();
  expect("state" in w && w.state.status).toBe("ok");
});

test("example.json is read; hasHarvest and hasDisplay reflect the files present", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "nu");
  await writeWidget(c, "complet", declarationWidget(), { "example.json": '{"x":1}', "harvest.mjs": "export default async () => 1", "display.html": "<p>a</p>" });
  const { widgets } = await readHome(c, widgetsFolder);
  const nu = widgets.find((w) => w.id === "nu")!;
  const full = widgets.find((w) => w.id === "complet")!;
  expect("declaration" in nu && [nu.example, nu.hasHarvest, nu.hasDisplay]).toEqual([null, false, false]);
  expect("declaration" in full && [full.example, full.hasHarvest, full.hasDisplay]).toEqual([{ x: 1 }, true, true]);
});

test("hasHarvest true with workflow.json alone; hasWorkflow says so", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "releve", declarationWidget(), { "workflow.json": '{"version":1,"blocs":[]}' });
  await writeWidget(c, "ancien", declarationWidget(), { "harvest.mjs": "export default async () => 1" });
  const { widgets } = await readHome(c, widgetsFolder);
  const stream = widgets.find((w) => w.id === "releve")!;
  const old = widgets.find((w) => w.id === "ancien")!;
  expect("declaration" in stream && [stream.hasHarvest, stream.hasWorkflow]).toEqual([true, true]);
  expect("declaration" in old && [old.hasHarvest, old.hasWorkflow]).toEqual([true, false]);
});

test("a widget.json that is a symbolic link outside the folder is refused", async () => {
  const { c, widgetsFolder } = await space();
  const outside = await tempFolder();
  await writeFile(join(outside, "autre.json"), JSON.stringify(declarationWidget()));
  await mkdir(join(c.widgets, "lien"), { recursive: true });
  await symlink(join(outside, "autre.json"), join(c.widgets, "lien", "widget.json"));
  const w = (await readHome(c, widgetsFolder)).widgets[0]!;
  expect("error" in w).toBe(true);
});

test("widgets folder absent → empty home", async () => {
  const c = spacePaths(await tempFolder());
  expect(await readHome(c, await tempFolder())).toEqual({ widgets: [] });
});

test("readOneWidget reads one widget; a link named like a widget, or an unknown id, is none", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "ok");
  const elsewhere = await tempFolder();
  await writeWidget(spacePaths(elsewhere), "mac");
  await symlink(join(spacePaths(elsewhere).widgets, "mac"), join(c.widgets, "lien"));
  expect((await readOneWidget(c, widgetsFolder, "ok"))?.id).toBe("ok");
  expect(await readOneWidget(c, widgetsFolder, "lien")).toBeUndefined();
  expect(await readOneWidget(c, widgetsFolder, "absent")).toBeUndefined();
  expect(await readOneWidget(c, widgetsFolder, "../ok")).toBeUndefined();
});

test("resume.json is parsed; absent is null; a link outside the folder or an oversized file is refused", async () => {
  const { c, widgetsFolder } = await space();
  const resume = async (id: string) => {
    const w = (await readOneWidget(c, widgetsFolder, id))!;
    return "declaration" in w ? w.resume : "error";
  };
  await writeWidget(c, "sans");
  expect(await resume("sans")).toBeNull();
  await writeWidget(c, "ok", undefined, { "resume.json": JSON.stringify({ a_lire: { elements: "articles", titre: "t", lien: "u" } }) });
  expect(await resume("ok")).toEqual({ a_lire: { elements: "articles", titre: "t", lien: "u" } });
  await writeWidget(c, "gros", undefined, { "resume.json": " ".repeat(RESUME_MAX_BYTES + 1) });
  expect(await resume("gros")).toEqual({ errors: [expect.stringContaining("trop grand")] });
  const outside = await tempFolder();
  await writeFile(join(outside, "resume.json"), "{}");
  await writeWidget(c, "lien");
  await symlink(join(outside, "resume.json"), join(c.widgets, "lien", "resume.json"));
  expect(await resume("lien")).toEqual({ errors: [expect.stringContaining("sort du dossier")] });
});

test("a resume.json that is not a file is an error for that widget only, the home still reads the others", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "dossier");
  await mkdir(join(c.widgets, "dossier", "resume.json"));
  await writeWidget(c, "autre");
  const { widgets } = await readHome(c, widgetsFolder);
  expect(widgets.map((w) => w.id)).toEqual(["autre", "dossier"]);
  const w = widgets.find((x) => x.id === "dossier")!;
  expect("declaration" in w && w.resume).toEqual({ errors: [expect.stringContaining("resume.json")] });
});

test("a FIFO in place of widget.json or example.json never hangs the home read", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "tube");
  await rm(join(c.widgets, "tube", "widget.json"));
  spawnSync("mkfifo", [join(c.widgets, "tube", "widget.json")]);
  await writeWidget(c, "exemple");
  await rm(join(c.widgets, "exemple", "example.json"), { force: true });
  spawnSync("mkfifo", [join(c.widgets, "exemple", "example.json")]);
  await writeWidget(c, "autre");
  const { widgets } = await readHome(c, widgetsFolder);
  expect(widgets.map((w) => w.id)).toEqual(["autre", "exemple", "tube"]);
  expect("error" in widgets.find((w) => w.id === "tube")!).toBe(true);
  const ex = widgets.find((w) => w.id === "exemple")!;
  expect("declaration" in ex && ex.example).toBeNull();
  spawnSync("mkfifo", [c.layout]);
  expect(await readFreeLayout(c)).toEqual([]);
  await expect(readFreeLayout(c, true)).rejects.toThrow();
}, 5000);

test("only the journee folder may declare builtin, and it must", async () => {
  const { c, widgetsFolder } = await space();
  const tile = { ...declarationWidget(), builtin: "journee", sources: { account: [], public: [], web: false } };
  await writeWidget(c, "journee", tile);
  await writeWidget(c, "autre", tile);
  const { widgets } = await readHome(c, widgetsFolder);
  expect("declaration" in widgets.find((w) => w.id === "journee")!).toBe(true);
  expect("error" in widgets.find((w) => w.id === "autre")!).toBe(true);
  await writeWidget(c, "journee", declarationWidget());
  expect("error" in (await readOneWidget(c, widgetsFolder, "journee"))!).toBe(true);
});

test("meteo-ressac and flux are reserved: an agent widget there is an error tile", async () => {
  const { c, widgetsFolder } = await space();
  await writeWidget(c, "flux", declarationWidget(undefined, { sources: { account: [], public: [] } }));
  expect("error" in (await readOneWidget(c, widgetsFolder, "flux"))!).toBe(true);
  for (const id of ["flux", "meteo-ressac"]) {
    await writeWidget(c, id, await readFile(join(DEFAULT_TEMPLATES, "fr", "widgets", id, "widget.json"), "utf8"));
    const w = (await readOneWidget(c, widgetsFolder, id))!;
    expect("declaration" in w && w.declaration.builtin, id).toBe(id);
  }
});
