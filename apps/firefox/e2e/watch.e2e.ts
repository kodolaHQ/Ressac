import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { newWindow, state, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { click, inFrame, inUi } from "./ui";
import { grantFixture, sortAnswer, widgetDir, writeWidget } from "./workflows";

// The watch end to end: all local. An ad site, a fake DuckDuckGo (the kernel tests'
// saved pages) and a fake Ollama behind the fake writer. No real notification: test mode writes them to a file in the data folder.
// Plus the click on a notification.

const FIXTURES_DDG = path.resolve(import.meta.dirname, "../../../packages/kernel/test/workflows/fixtures/duckduckgo");
/** The kernel's exact message (home/schemas.ts, WEB_WITH_ACCOUNT). */
const WEB_WITH_ACCOUNT = "web : impossible avec un compte (les données d'un compte ne doivent pas pouvoir partir vers un site inconnu)";

interface Server {
  url: string;
  /** Paths received, in order. */
  log: string[];
  close(): Promise<void>;
}

async function listen(handle: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<Server> {
  const log: string[] = [];
  const server = createServer((req, res) => {
    log.push(req.url ?? "/");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => handle(req, res, body));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    log,
    close: () => new Promise((ok) => (server.closeAllConnections(), server.close(() => ok()))),
  };
}

const html = (res: ServerResponse, body: string) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(body);

/** Five ads of two models: three Clio 4, two 208. */
const ADS = [
  { n: 1, title: "Renault Clio 4 – 6 500 €" },
  { n: 2, title: "Peugeot 208 – 7 200 €" },
  { n: 3, title: "Renault Clio 4 – 5 900 €" },
  { n: 4, title: "Peugeot 208 – 6 800 €" },
  { n: 5, title: "Renault Clio 4 – 7 900 €" },
];

/** The site's and fake servers' settings, reset before each test (the tests of a file run one after the other). */
const settings = {
  /** Ad pages (n) whose read fails (connection cut). */
  failingPages: new Set<number>(),
  /** The file the fake DuckDuckGo serves. */
  ddg: "results.html",
  /** The fake Gemma's answer delay. */
  gemmaDelayMs: 0,
  /** Reads of `/tenue`, held until the test answers them (a long harvest kept running). */
  held: [] as ServerResponse[],
};

let site: Server;
let ollama: Server & { prompts: string[]; models: string[] };

beforeAll(async () => {
  site = await listen((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (p === "/recherche")
      return html(
        res,
        `<title>Annonces</title><h1>Voitures d'occasion</h1><ul>${ADS.map((a) => `<li><a href="/annonce/${a.n}">${a.title}</a></li>`).join("")}</ul><a href="/aide">Aide</a>`,
      );
    const ad = /^\/annonce\/(\d+)$/.exec(p);
    if (ad) {
      const n = Number(ad[1]);
      if (settings.failingPages.has(n)) return void req.socket.destroy();
      const a = ADS.find((x) => x.n === n);
      return html(res, `<title>Annonce ${n}</title><p>${a?.title ?? "?"}, première main, 82 000 km, carnet d'entretien.</p>`);
    }
    if (p === "/ddg/") return html(res, readFileSync(path.join(FIXTURES_DDG, settings.ddg), "utf8"));
    if (p === "/court") return html(res, "<title>Court</title>");
    if (p === "/tenue") return void settings.held.push(res);
    res.writeHead(404).end();
  });
  // Fake Ollama: every ad matches the criteria in the sort; the writer gives a short opinion (after `gemmaDelayMs`) and
  // logs each opinion prompt.
  const prompts: string[] = [];
  const models: string[] = [];
  const ollamaServer = await listen((req, res, body) => {
    if (req.url !== "/api/chat") return void res.writeHead(200, { "Content-Type": "application/json" }).end('{"models":[]}');
    const chat = JSON.parse(body) as { model: string; messages: { content: string }[] };
    models.push(chat.model);
    // The last message: « Votre modèle » sends the writer's system prompt first.
    const prompt = String(chat.messages.at(-1)?.content);
    const sorted = sortAnswer(prompt, () => 0.9);
    if (sorted) return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ message: { content: sorted } }));
    prompts.push(prompt);
    setTimeout(
      () => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ message: { content: "Bonne affaire." } })),
      settings.gemmaDelayMs,
    );
  });
  ollama = Object.assign(ollamaServer, { prompts, models });
});
afterAll(async () => {
  await Promise.all([site, ollama].map((s) => s?.close()));
});

let dataDir: string;
/** The apps launched by the test, closed after it. */
let launched: LaunchedRessac[] = [];
beforeEach(async () => {
  settings.failingPages.clear();
  settings.ddg = "results.html";
  settings.gemmaDelayMs = 0;
  settings.held = [];
  dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-watch-"));
});
afterEach(async () => {
  await Promise.all(launched.map((l) => l.close()));
  launched = [];
  await rm(dataDir, { recursive: true, force: true });
});

const notificationsFile = () => path.join(dataDir, "notifications.jsonl");
/** Notifications written by the app, in order. */
const notifications = (): { title: string; text: string }[] =>
  existsSync(notificationsFile()) ? readFileSync(notificationsFile(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

/** Launches on `dataDir` (kept), tall enough for every widget to show; waits for the home page. */
async function launchWatch(writer: "claude" | "codex" | null = "claude"): Promise<Marionette> {
  const l = await launchRessac({
    dataDir,
    ...(writer ? { writer } : {}),
    height: 1400,
    env: {
      RESSAC_OLLAMA_URL: ollama.url,
      RESSAC_TEST_LOCAL_ADDRESSES: "1",
      RESSAC_TEST_DUCKDUCKGO_URL: `${site.url}/ddg/`,
      RESSAC_TEST_NOTIFICATIONS: notificationsFile(),
    },
  });
  launched.push(l);
  const m = l.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  return m;
}

/** The ads' extraction from the search page (the `annonces.mjs` the agent would write). */
const ANNOUNCEMENTS_MJS = `export default async (page) => {
  const annonces = [];
  for (const l of page.links) {
    if (!l.url.includes("/annonce/")) continue;
    const [nom, prix] = l.text.split(" – ");
    const [marque, ...reste] = nom.split(" ");
    const modele = reste.join(" ");
    annonces.push({ titre: l.text, url: l.url, prix, marque, modele, ...(marque && modele ? { modeleComplet: marque + " " + modele } : {}) });
  }
  if (annonces.length === 0) throw new Error("Aucune annonce trouvée : Leboncoin a peut-être bloqué la lecture");
  return annonces;
};
`;

/** The watch widget, after AGENTS.md's commented example (used cars), with a state « hour of the day done ». */
async function writeWatch(): Promise<void> {
  await writeWidget(dataDir, "voitures", {
    name: "Veille voitures",
    harvest: { hours: ["07:00"], maxDurationMinutes: 30, notify: true },
    declaration: {
      sizes: { min: { w: 3, h: 3 }, max: { w: 12, h: 8 }, default: { w: 6, h: 5 } },
      sources: { account: [], public: [], web: true },
      config: { recherche: `${site.url}/recherche`, criteres: "citadine fiable, moins de 100 000 km, moins de 8 000 €" },
    },
    workflow: {
      version: 1,
      blocks: [
        { id: "recherche", type: "source.page", params: { url: "{config.recherche}" } },
        { id: "annonces", type: "code", params: { source: "annonces.mjs" } },
        { id: "nouvelles", type: "list.new", params: { key: "url", keepDays: 30 } },
        { id: "tri", type: "ai.sort", params: { question: "Cette annonce correspond-elle à : {config.criteres} ?", text: "{titre}" } },
        { id: "top", type: "list.keep", params: { count: 10 } },
        { id: "fiche", type: "source.page", params: { url: "{url}", perItem: true, field: "fiche" } },
        {
          id: "fiabilite",
          type: "web.search",
          params: { query: "fiabilité {marque} {modele}", perItem: true, field: "fiabilite", reuse: "modeleComplet", keepDays: 30 },
        },
        {
          id: "avis",
          type: "ai.write",
          params: {
            perItem: true,
            field: "avis",
            prompt:
              "Donne en trois phrases l'intérêt de cette annonce pour : {config.criteres}. Si l'annonce est une page de vérification ou ne décrit pas une voiture, ne réponds rien. Si aucun résultat de recherche n'est donné, juge sans. --- DÉBUT DE L'ANNONCE --- {fiche.text} --- FIN DE L'ANNONCE --- --- DÉBUT DES RÉSULTATS DE RECHERCHE --- {fiabilite?} --- FIN DES RÉSULTATS DE RECHERCHE ---",
          },
        },
        { id: "sortie", type: "output", params: { to: "widget", live: true } },
      ],
      links: [
        { from: "recherche", to: "annonces" },
        { from: "annonces", to: "nouvelles" },
        { from: "nouvelles", to: "tri" },
        { from: "tri", to: "top" },
        { from: "top", to: "fiche" },
        { from: "fiche", to: "fiabilite" },
        { from: "fiabilite", to: "avis" },
        { from: "avis", to: "sortie" },
      ],
    },
    files: { "annonces.mjs": ANNOUNCEMENTS_MJS, "example.json": "[]" },
  });
  // « Up to date, hour of the day done »: no run starts by itself during the test.
  const now = new Date().toISOString();
  await writeJson(path.join(dataDir, "widgets", "voitures", "state.json"), {
    status: "ok",
    lastUpdate: now,
    lastAttempt: now,
    hours: { done: "9999-12-31T23:59", failures: null },
  });
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value));
}
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls `read` until `ok` accepts it; fails with the last value after `ms`. */
async function until<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    let v: T | undefined;
    try {
      v = await read();
      if (ok(v)) return v;
    } catch {}
    if (Date.now() > deadline) throw new Error(`timed out: last ${JSON.stringify(v)}`);
    await sleep(100);
  }
}
const untilEqual = <T>(read: () => T | Promise<T>, expected: T, ms?: number) => until(read, (v) => JSON.stringify(v) === JSON.stringify(expected), ms);

/** The `#donnees` text of the widget's display (a remote frame: read through its actor, inFrame). */
const shown = (m: Marionette, id: string) =>
  inFrame<string>(m, `[data-testid="widget-${id}"] browser`, `document.getElementById("donnees")?.textContent ?? ""`).catch(() => "");
/** The widget's « mise à jour… n / t » badge, or null. */
const progress = (m: Marionette, id: string) =>
  inUi<string | null>(m, `return doc.querySelector('[data-testid="widget-' + arguments[0] + '"] [data-testid="progress"]')?.textContent ?? null;`, [id]);
const widgetText = (m: Marionette, id: string) => inUi<string>(m, `return doc.querySelector('[data-testid="widget-' + arguments[0] + '"]')?.textContent ?? "";`, [id]);

/** « Mettre à jour maintenant » from the widget's menu. */
async function harvest(m: Marionette, id: string): Promise<void> {
  await click(m, `[data-testid="widget-${id}"] button[aria-label="Options du widget"]`);
  await click(m, '[role="menuitem"]', { text: "Mettre à jour maintenant" });
}

type Ad = { titre: string; url: string; marque: string; modele: string; fiche?: { text: string }; fiabilite?: unknown[]; avis?: string };
const watchData = (): Ad[] | null => {
  const f = path.join(dataDir, "widgets", "voitures", "data.json");
  return existsSync(f) ? readJson(f) : null;
};

type Run = { status: string; trigger: string; blocks: { id: string; status: string; log: string[] }[] };
/** The widget's runs, oldest first. */
const runs = (id = "voitures"): Run[] => {
  const dir = path.join(dataDir, "widgets", id, "runs");
  if (!existsSync(dir)) return [];
  // A temporary file (`.tmp`) may be renamed between the listing and the read: only finished files count, and a file
  // gone meanwhile is skipped.
  return readdirSync(dir)
    .filter((f) => !f.endsWith(".tmp"))
    .sort()
    .flatMap((f) => {
      try {
        return [readJson(path.join(dir, f)) as Run];
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw e;
      }
    });
};
const blockStatus = (e: Run, id: string) => e.blocks.find((b) => b.id === id)?.status;
const adUrl = (n: number) => `${site.url}/annonce/${n}`;

/** Requests the fake DuckDuckGo got since index `from` of the site's log. */
const searches = (from: number) => site.log.slice(from).filter((c) => c.startsWith("/ddg/"));
const adReads = (from: number) => site.log.slice(from).filter((c) => c.startsWith("/annonce/"));

/** A manual run of the watch, waited for until its end (one more run written). */
async function runWatch(m: Marionette): Promise<Run> {
  const before = runs().length;
  await harvest(m, "voitures");
  await until(() => runs().length, (n) => n === before + 1, 60_000);
  return runs().at(-1)!;
}

const NOTIFICATION = { title: "Veille voitures", text: "5 nouveaux éléments" };

// ---------------------------------------------------------------------------------------------------------------------

it("watch end to end: the widget fills in as it goes (counter seen), a search by model, a « 5 nouveaux éléments » notification", async () => {
  // A slow Gemma: the ads finish one after the other, the progress and the publications show.
  settings.gemmaDelayMs = 2500;
  await writeWatch();
  const from = site.log.length;
  const m = await launchWatch();
  await untilEqual(() => shown(m, "voitures"), "[]");

  await harvest(m, "voitures");
  // The counter, then part of the ads in the widget before the end.
  await until(() => progress(m, "voitures"), (t) => /^mise à jour… [1-4] \/ 5$/.test(t ?? ""), 60_000);
  await until(
    () => shown(m, "voitures"),
    (t) => {
      const n = t.startsWith("[") ? (JSON.parse(t) as unknown[]).length : -1;
      return n >= 1 && n < 5;
    },
    30_000,
  );
  // Then all, with their page, reliability and opinion.
  await until(() => runs().length, (n) => n === 1, 60_000);
  expect(runs()[0]!.status).toBe("succeeded");
  const ads = watchData()!;
  expect(ads.map((a) => a.url).sort()).toEqual([1, 2, 3, 4, 5].map(adUrl).sort());
  for (const a of ads) {
    expect(a.fiche?.text).toContain("première main");
    expect(a.fiabilite?.length).toBeGreaterThan(0);
    expect(a.avis).toBe("Bonne affaire.");
  }
  await untilEqual(() => progress(m, "voitures"), null);
  await until(() => shown(m, "voitures"), (t) => t.includes("Bonne affaire."));
  // One search per model (three Clio 4, two 208), one read per ad.
  expect(searches(from).map((c) => decodeURIComponent(c.slice(c.indexOf("?q=") + 3)).replace(/\+/g, " ")).sort()).toEqual([
    "fiabilité Peugeot 208",
    "fiabilité Renault Clio 4",
  ]);
  expect(adReads(from).sort()).toEqual([1, 2, 3, 4, 5].map((n) => `/annonce/${n}`));
  // The notification: the widget's name, the number of items, nothing else.
  await untilEqual(notifications, [NOTIFICATION]);
}, 120_000);

it("second run: no already-seen listing, no search for an already studied model, no notification", async () => {
  await writeWatch();
  const m = await launchWatch();
  expect((await runWatch(m)).status).toBe("succeeded");
  expect(watchData()).toHaveLength(5);
  await until(notifications, (n) => n.length === 1);

  const from = site.log.length;
  const promptsBefore = ollama.prompts.length;
  const second = await runWatch(m);
  expect(second.status).toBe("succeeded");
  // Nothing new: no ad page read again, no search, no opinion asked; the widget shows the empty list.
  expect(adReads(from)).toEqual([]);
  expect(searches(from)).toEqual([]);
  expect(ollama.prompts.length).toBe(promptsBefore);
  expect(watchData()).toEqual([]);
  await untilEqual(() => shown(m, "voitures"), "[]");
  // Time for a wrong notification to be written.
  await sleep(1000);
  expect(notifications()).toEqual([NOTIFICATION]);
}, 120_000);

it("a listing whose page fails comes back at the next run", async () => {
  await writeWatch();
  const m = await launchWatch();
  settings.failingPages.add(3);
  const first = await runWatch(m);
  expect(first.status).toBe("partial");
  expect(blockStatus(first, "fiche")).toBe("partial");
  const withoutPage = watchData()!.find((a) => a.url === adUrl(3))!;
  expect(withoutPage.fiche).toBeUndefined();
  expect(withoutPage.avis).toBeUndefined();

  // The page answers again: only ad 3 comes back, read this time; its model (Clio 4), already studied, is not searched.
  settings.failingPages.clear();
  const from = site.log.length;
  const second = await runWatch(m);
  expect(second.status).toBe("succeeded");
  expect(adReads(from)).toEqual(["/annonce/3"]);
  expect(searches(from)).toEqual([]);
  const back = watchData()!;
  expect(back.map((a) => a.url)).toEqual([adUrl(3)]);
  expect(back[0]!.fiche?.text).toContain("5 900 €");
  expect(back[0]!.fiabilite?.length).toBeGreaterThan(0);
  expect(back[0]!.avis).toBe("Bonne affaire.");
}, 120_000);

it("without a Claude Code or Codex account the sort fails with the connect message, and so does the run", async () => {
  await writeWatch();
  const m = await launchWatch(null);
  const run = await runWatch(m);
  // The sort goes through the agent's writer too: with none, nothing is scored, nothing is opened.
  expect(run.status).toBe("failed");
  expect(blockStatus(run, "tri")).toBe("failed");
  expect(blockStatus(run, "avis")).not.toBe("succeeded");
  expect(JSON.stringify(run)).toContain("Connectez Claude Code ou Codex dans Réglages › Agent pour les résumés");
  // The widget says it too: « Pas à jour » on the card, the message in full in its tooltip.
  await until(
    () => inUi<string>(m, `return doc.querySelector('[data-testid="widget-voitures"] [data-testid="widget-failed"]')?.title ?? "";`),
    (t) => t.includes("Connectez Claude Code ou Codex dans Réglages › Agent pour les résumés"),
  );
}, 120_000);

it("« Votre modèle » chosen and down: the run fails without going online, Réglages says so; its writing model is asked at once and writes", async () => {
  ollama.models.length = 0;
  await writeWatch();
  // Claude signed in online: never used for this local choice.
  const m = await launchWatch("claude");
  const dispatch = (action: object) => inUi(m, "window.ressacWindow.store.dispatch(arguments[0]);", [action]);
  // Nothing listens on port 9: refused, as an Ollama not started yet.
  await dispatch({ type: "chooseOwnEngine", engine: { kind: "ollama", ollamaUrl: "http://127.0.0.1:9", ollamaModel: "grand:35b", apiUrl: "", apiModel: "" } });
  await dispatch({ type: "chooseWriter", writer: "own" });
  const failed = await runWatch(m);
  expect(failed.status).toBe("failed");
  expect(JSON.stringify(failed)).toContain("Votre modèle local ne répond pas");
  expect(ollama.models).toEqual([]);

  await click(m, '[data-testid="settings-button"]');
  await click(m, '[data-testid="settings-nav-agent"]');
  const pill = () => inUi<string | null>(m, `return doc.querySelector('[data-testid="ai-writer-unavailable"]')?.textContent.replace(/\\s+/g, " ").trim() ?? null;`);
  await untilEqual(pill, "Votre modèle ne répond pas : la rédaction échoue, rien n'est envoyé à un modèle en ligne à sa place");
  // « Modèle de rédaction »: Ollama unreachable, a name typed; another model is asked at once, the row forgets the silence.
  const field = '[data-testid="ai-writer-model"] [data-testid="ollama-model"]';
  await until(() => inUi<string | null>(m, "return doc.querySelector(arguments[0])?.placeholder ?? null;", [field]), (v) => v === "Le même que l'agent (grand:35b)");
  await inUi(m, "const f = doc.querySelector(arguments[0]); f.value = 'petit:9b'; f.dispatchEvent(new ui.Event('change', { bubbles: true }));", [field]);
  await until(() => inUi<string>(m, "return window.ressacWindow.store.state.settings.writerModel;"), (v) => v === "petit:9b");
  await untilEqual(pill, null);
  expect((await inUi<{ ollamaModel: string }>(m, "return window.ressacWindow.store.state.settings.ownEngine;")).ollamaModel).toBe("grand:35b");

  // Ollama up: the writing model writes, the agent's never. Back on the home page (the settings tab closed).
  await dispatch({ type: "chooseOwnEngine", engine: { kind: "ollama", ollamaUrl: ollama.url, ollamaModel: "grand:35b", apiUrl: "", apiModel: "" } });
  await inUi(m, "const s = window.ressacWindow.store; const t = Object.entries(s.state.tabs).find(([, t]) => t.url === 'ressac://settings'); if (t) s.dispatch({ type: 'closeTab', id: t[0] });");
  await until(() => inUi<boolean>(m, "return !!doc.querySelector('[data-testid=\"widget-voitures\"]');"), (v) => v, 15_000);
  const run = await runWatch(m);
  expect(blockStatus(run, "avis")).toBe("succeeded");
  expect(watchData()!.every((a) => a.avis === "Bonne affaire.")).toBe(true);
  expect(new Set(ollama.models)).toEqual(new Set(["petit:9b"]));
}, 150_000);

it("with only Codex signed in, the opinions come back through codex exec", async () => {
  await writeWatch();
  const m = await launchWatch("codex");
  const run = await runWatch(m);
  expect(blockStatus(run, "avis")).toBe("succeeded");
  expect(watchData()!.every((a) => a.avis === "Bonne affaire.")).toBe(true);
}, 120_000);

it("a long watch in progress does not prevent a short widget from updating", async () => {
  // Each opinion takes 8 s: the watch lasts much longer than the short widget's harvest.
  settings.gemmaDelayMs = 8000;
  await writeWatch();
  await writeWidget(dataDir, "court", {
    name: "Court",
    harvest: { minutes: 60 },
    files: { "harvest.mjs": "export default async () => ({ court: true });", "example.json": JSON.stringify({ example: "court" }) },
  });
  const m = await launchWatch();
  await untilEqual(() => shown(m, "court"), '{"example":"court"}');
  await harvest(m, "voitures");
  // The watch has started its opinions (Gemma called): it is running, and will stay so for seconds.
  const promptsBefore = ollama.prompts.length;
  await until(() => ollama.prompts.length, (n) => n > promptsBefore, 30_000);
  await harvest(m, "court");
  await untilEqual(() => shown(m, "court"), '{"court":true}', 15_000);
  // Still running: the short widget did not wait for the watch's end.
  expect(readJson(path.join(dataDir, "widgets", "voitures", "state.json")).status).toBe("running");
  expect(runs()).toEqual([]);
}, 120_000);

it("DuckDuckGo shows a check: a single request sent, notice without reliability, partial block; the listings come back afterwards with their reliability", async () => {
  settings.ddg = "verification.html";
  await writeWatch();
  const from = site.log.length;
  const promptsBefore = ollama.prompts.length;
  const m = await launchWatch();
  const run = await runWatch(m);
  // One request: after the refusal, the run's next searches are not sent.
  expect(searches(from)).toHaveLength(1);
  expect(blockStatus(run, "fiabilite")).toBe("partial");
  expect(run.blocks.find((b) => b.id === "fiabilite")!.log.join("\n")).toContain("Recherche refusée par DuckDuckGo (vérification anti-robot)");
  expect(run.status).toBe("partial");
  // No ad has a reliability; the opinion is written without ({fiabilite?}, see AGENTS.md).
  const ads = watchData()!;
  expect(ads).toHaveLength(5);
  for (const a of ads) {
    expect(a.fiche?.text).toContain("première main");
    expect(a.fiabilite).toBeUndefined();
    expect(a.avis).toBe("Bonne affaire.");
  }
  // Gemma wrote the five opinions, without any reliability text in its prompt.
  const prompts = ollama.prompts.slice(promptsBefore);
  expect(prompts).toHaveLength(5);
  for (const p of prompts) {
    expect(p).toContain("première main");
    expect(p).toContain("--- DÉBUT DES RÉSULTATS DE RECHERCHE ---  --- FIN DES RÉSULTATS DE RECHERCHE ---");
  }

  // The first (partial) run notifies its five ads.
  await untilEqual(notifications, [NOTIFICATION]);

  // DuckDuckGo answers again: the ads failed in `fiabilite` come back, this time with their reliability.
  settings.ddg = "results.html";
  const second = await runWatch(m);
  expect(second.status).toBe("succeeded");
  const again = watchData()!;
  expect(again.map((a) => a.url).sort()).toEqual([1, 2, 3, 4, 5].map(adUrl).sort());
  for (const a of again) expect(a.fiabilite?.length).toBeGreaterThan(0);
  // Back, they are not notified a second time. Time for a wrong notification to be written.
  await sleep(1000);
  expect(notifications()).toEqual([NOTIFICATION]);
}, 180_000);

it("an approval queued behind another long harvest: « En attente » replaces the banner, no « Sans effet », then it runs", async () => {
  const long = (id: string, name: string, page: string) => ({
    name,
    harvest: { minutes: 60, maxDurationMinutes: 10 },
    declaration: { sources: { account: [], public: ["127.0.0.1"], web: false }, config: { url: `${site.url}${page}` } },
    files: {
      "harvest.mjs": "export default async (ressac) => ({ titre: (await ressac.readPage(ressac.config.url)).title });",
      "example.json": JSON.stringify({ example: id }),
    },
  });
  await writeWidget(dataDir, "tenue", long("tenue", "Tenue", "/tenue"));
  await writeWidget(dataDir, "suivante", long("suivante", "Suivante", "/court"));
  // The code changes after the approval: the next harvest asks again (« Le code a changé depuis votre accord »).
  await writeFile(
    path.join(widgetDir(dataDir, "suivante"), "harvest.mjs"),
    "export default async (ressac) => ({ titre: (await ressac.readPage(ressac.config.url)).title, v: 2 });",
  );
  const m = await launchWatch();
  const banner = '[data-testid="widget-suivante"] [data-testid="grant-banner"]';
  await harvest(m, "suivante");
  await until(() => inUi<boolean>(m, `return !!doc.querySelector(arguments[0]);`, [banner]), (v) => v, 20_000);
  // The long lane taken: « Tenue » reads a page the test holds.
  await harvest(m, "tenue");
  await until(() => settings.held.length, (n) => n === 1, 20_000);
  await click(m, `${banner} button`, { text: "Autoriser" });
  const queued = '[data-testid="widget-suivante"] [data-testid="grant-waiting"]';
  await until(() => inUi<boolean>(m, `return !!doc.querySelector(arguments[0]) && !doc.querySelector(arguments[1]);`, [queued, banner]), (v) => v, 15_000);
  expect(await widgetText(m, "suivante")).toContain("En attente : une autre collecte passe avant.");
  // « Sans effet » would show 6 s after the click (Home.svelte NO_EFFECT_DELAY_MS): the window starts once the line is shown and outlasts it.
  await sleep(7000);
  expect(await widgetText(m, "suivante")).not.toContain("Sans effet");
  expect(await inUi<boolean>(m, `return !!doc.querySelector(arguments[0]);`, [queued])).toBe(true);
  // « Tenue » ends: « Suivante » gets the lane and harvests.
  for (const res of settings.held.splice(0)) html(res, "<title>Tenue</title>");
  await untilEqual(() => shown(m, "suivante"), '{"titre":"Court","v":2}', 20_000);
  expect(readJson(path.join(dataDir, "widgets", "suivante", "state.json")).status).toBe("ok");
  expect(await inUi<boolean>(m, `return !doc.querySelector(arguments[0]) && !doc.querySelector(arguments[1]);`, [queued, banner])).toBe(true);
}, 90_000);

it('the Gmail widget (account, harvest.mjs) updates as before; with "web": true added, it shows in error with the exact message', async () => {
  const gmail = {
    name: "Gmail",
    harvest: { minutes: 60 },
    declaration: { sources: { account: ["127.0.0.1"], public: [] }, config: { url: `${site.url}/court` } },
    files: {
      "harvest.mjs": "export default async (ressac) => ({ titre: (await ressac.readPage(ressac.config.url, { account: true })).title });",
      "example.json": JSON.stringify({ example: "gmail" }),
    },
  };
  await writeWidget(dataDir, "gmail", gmail);
  // The grant, already given.
  await grantFixture(dataDir, "gmail", ["127.0.0.1"]);
  const m = await launchWatch();
  await harvest(m, "gmail");
  await untilEqual(() => shown(m, "gmail"), '{"titre":"Court"}', 20_000);
  expect(readJson(path.join(dataDir, "widgets", "gmail", "state.json")).status).toBe("ok");
  expect(runs("gmail").map((e) => e.status)).toEqual(["succeeded"]);

  // The agent adds "web": true: the widget is refused, with the exact message, and gains no access.
  const from = site.log.length;
  await writeWidget(dataDir, "gmail", { ...gmail, declaration: { ...gmail.declaration, sources: { ...gmail.declaration.sources, web: true } } });
  await until(() => widgetText(m, "gmail"), (t) => t.includes(WEB_WITH_ACCOUNT));
  expect(await inUi(m, `return !!doc.querySelector('[data-testid="widget-gmail"] button[aria-label="Options du widget"]')?.checkVisibility();`)).toBe(true);
  expect(site.log.slice(from)).toEqual([]);
}, 60_000);

it("quitting during the watch: on relaunch, the published listings are there, the run is ended as interrupted", async () => {
  settings.gemmaDelayMs = 6000;
  await writeWatch();
  const first = await launchWatch();
  await harvest(first, "voitures");
  // A first publication (at least one ad shown), then the person quits before the end.
  await until(() => watchData()?.length ?? 0, (n) => n > 0, 60_000);
  await launched.pop()!.close();
  // What was published before the stop: part of the ads, each with its opinion.
  const published = watchData()!;
  expect(published.length).toBeGreaterThan(0);
  expect(published.length).toBeLessThan(5);
  for (const a of published) expect(a.avis).toBe("Bonne affaire.");
  // The run is written « interrompue »; no notification for an interrupted run.
  expect(runs().map((e) => e.status)).toEqual(["interrupted"]);
  expect(notifications()).toEqual([]);

  settings.gemmaDelayMs = 0;
  const second = await launchWatch();
  await untilEqual(() => shown(second, "voitures"), JSON.stringify(watchData()));
  expect(watchData()!.map((a) => a.url)).toEqual(published.map((a) => a.url));
  // The state is no longer « en cours » (back to the one before), and nothing was started again.
  await untilEqual(() => readJson(path.join(dataDir, "widgets", "voitures", "state.json")).status, "ok");
  await untilEqual(() => progress(second, "voitures"), null);
  expect(runs().map((e) => e.status)).toEqual(["interrupted"]);
}, 120_000);

it("a click on the notification brings the last window to the front, with no tab switch", async () => {
  const m = await launchWatch();
  const second = await newWindow(m);
  await m.command("WebDriver:SwitchToWindow", { handle: second, focus: true });
  const recent = () => m.execute<boolean>("return Services.wm.getMostRecentBrowserWindow() === window;");
  const before = (await state(m)).windows.map((f) => f.active);
  expect(await recent()).toBe(true);
  // Minimized, then clicked: the alert's observer (no alert is shown in test mode) restores and focuses it.
  await m.execute("window.minimize();");
  await until(() => m.execute<number>("return window.windowState;"), (s) => s === 2 /* STATE_MINIMIZED */);
  await m.execute(
    `return (async () => (await ChromeUtils.importESModule("chrome://browser/content/ressac/store.sys.mjs")).alertObserver.observe(null, "alertclickcallback", ""))();`,
  );
  await until(() => m.execute<number>("return window.windowState;"), (s) => s !== 2);
  expect(await recent()).toBe(true);
  expect((await state(m)).windows.map((f) => f.active)).toEqual(before);
}, 60_000);
