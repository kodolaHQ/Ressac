import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { codeHash } from "../../../packages/kernel/src/widgets/reads";
import type { Marionette } from "./marionette";
import { click, inUi, waitUi } from "./ui";

/** A widget's folder in the space: `<dataDir>/workspace/home/widgets/<id>`. */
export const widgetDir = (dataDir: string, id: string) => path.join(dataDir, "workspace", "home", "widgets", id);

/**
 * A fixture without account is approved as the kernel seeds an owner present at the update (`<folder>/reads.json`): its
 * domains, and any host (`web: true`). One written after the browser started would otherwise wait for « Autoriser », or be
 * held to its declared domains. `code`: a widget's approval is tied to its code (codeHash of its folder).
 */
export async function approveFixtureReads(folder: string, id: string, sources: { account?: string[]; public?: string[]; web?: boolean }, code?: string): Promise<void> {
  if (sources.account?.length) return;
  const file = path.join(folder, "reads.json");
  const all: Record<string, unknown> = await readFile(file, "utf8").then((t) => JSON.parse(t), () => ({}));
  all[id] = { public: [...(sources.public ?? [])].sort(), web: true, ...(code ? { code } : {}) };
  await mkdir(folder, { recursive: true });
  await writeFile(file, JSON.stringify(all));
}

/** A grant already given to a widget with an account (`<dataDir>/widgets/grants.json`), tied to its code as written now. */
export async function grantFixture(dataDir: string, id: string, domains: string[], profile = "default"): Promise<void> {
  const file = path.join(dataDir, "widgets", "grants.json");
  const all: Record<string, unknown> = await readFile(file, "utf8").then((t) => JSON.parse(t), () => ({}));
  all[id] = { domains, public: [], profile, code: await codeHash(widgetDir(dataDir, id)) };
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(all));
}

/**
 * The fake writer's answer to the kernel's sort prompt: `score(text)` for each numbered item, keyed by its number;
 * null for any other prompt.
 */
export function sortAnswer(prompt: string, score: (text: string) => number): string | null {
  const at = prompt.indexOf("\nItems:\n");
  if (!prompt.includes("Score each numbered item") || at < 0) return null;
  const items = [...prompt.slice(at + "\nItems:\n".length).matchAll(/^(\d+)\. (.*)$/gm)];
  return JSON.stringify({ scores: Object.fromEntries(items.map((m) => [m[1], score(m[2]!)])) });
}

/** A display that shows the data it gets by postMessage (`#donnees`). */
const DISPLAY = `<!doctype html><meta charset="utf-8"><pre id="donnees"></pre>
<script>
  addEventListener("message", (e) => {
    if (!e.data || e.data.type !== "widget") return;
    document.getElementById("donnees").textContent = JSON.stringify(e.data.data);
  });
</script>`;

/**
 * Writes a widget before launch: its declaration (`declaration` merged over the defaults), a display, its workflow and
 * code files if given, and an « up to date now » state so the scheduler does not harvest it at launch.
 */
export async function writeWidget(
  dataDir: string,
  id: string,
  o: { name: string; workflow?: unknown; harvest?: Record<string, unknown>; declaration?: Record<string, unknown>; files?: Record<string, string> },
): Promise<void> {
  const dir = widgetDir(dataDir, id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "widget.json"),
    JSON.stringify({
      name: o.name,
      description: "",
      sizes: { min: { w: 2, h: 1 }, max: { w: 6, h: 4 }, default: { w: 3, h: 2 } },
      sources: { account: [], public: [], web: false },
      ...(o.harvest ? { harvest: o.harvest } : {}),
      ...o.declaration,
    }),
  );
  await writeFile(path.join(dir, "display.html"), DISPLAY);
  if (o.workflow !== undefined) await writeFile(path.join(dir, "workflow.json"), typeof o.workflow === "string" ? o.workflow : JSON.stringify(o.workflow));
  for (const [name, text] of Object.entries(o.files ?? {})) await writeFile(path.join(dir, name), text);
  const declared = (o.declaration?.sources ?? {}) as { account?: string[]; public?: string[]; web?: boolean };
  await approveFixtureReads(path.join(dataDir, "widgets"), id, declared, await codeHash(dir));
  const state = path.join(dataDir, "widgets", id);
  await mkdir(state, { recursive: true });
  const now = new Date().toISOString();
  await writeFile(path.join(state, "state.json"), JSON.stringify({ status: "ok", lastUpdate: now, lastAttempt: now }));
}

/** The widget's workflow.json as on disk. */
export async function readWorkflow(dataDir: string, id: string): Promise<any> {
  return JSON.parse(await readFile(path.join(widgetDir(dataDir, id), "workflow.json"), "utf8"));
}

/** « Voir / modifier le workflow » from the widget's menu on the home page; waits for the builder. */
export async function openBuilder(m: Marionette, id: string): Promise<void> {
  await click(m, `[data-testid="widget-${id}"] button[aria-label="Options du widget"]`);
  await click(m, '[role="menuitem"]', { text: "Voir / modifier le workflow" });
  await waitUi(m, "return !!doc.querySelector('[data-testid=\"builder\"]')");
}

/** The ids of the canvas's visible nodes. */
export function nodes(m: Marionette): Promise<string[]> {
  return inUi(m, "return [...doc.querySelectorAll('.svelte-flow__node')].filter((n) => n.getBoundingClientRect().width > 0).map((n) => n.dataset.id)");
}
