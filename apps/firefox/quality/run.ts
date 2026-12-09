// `node quality/run.ts --scope branch [--areas a,b|none] [--full]` or `--scope release [--areas continuity] [--build packaged --app <path>]` (Node strips the types).
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { takeLock } from "./lock.ts";
import { reapRun, wipeMachine } from "./machine.ts";
import { appVersion, packagedGuard } from "./packaged.ts";
import { areasFor, buildIsFresh } from "./areas.ts";
import { e2eCards, recap, unscriptedCards } from "./recap.ts";
import { fillMissing, launchError, merge, readResults, type Report } from "./results.ts";
import { APP, REPO, qualityRoot, runDir } from "./paths.ts";
import { escapeRegExp, platformName } from "./util.ts";

const git = (...args: string[]) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

// The dev build has no omni.ja; dev-policy.sh rewrites policies.json as the last step of every build:ui, so its mtime is the build's end.
function buildTime(): number | null {
  const engine = path.join(APP, "engine");
  if (!fs.existsSync(engine)) return null;
  const times = fs.readdirSync(engine).filter((d) => d.startsWith("obj-")).flatMap((obj) => {
    try {
      return [Math.floor(fs.statSync(path.join(engine, obj, "dist/Ressac.app/Contents/Resources/distribution/policies.json")).mtimeMs / 1000)];
    } catch {
      return [];
    }
  });
  return times.length ? Math.max(...times) : null;
}

function lockOrRefuse(root: string): () => void {
  const got = takeLock(path.join(root, "run.lock"));
  return typeof got === "function" ? got : fail(`Une passe qualité tourne déjà (pid ${got}). Attends qu'elle finisse.`);
}

const scope = arg("scope");
if (scope !== "branch" && scope !== "release") fail("Usage : quality --scope branch [--areas a,b|none] [--full] | quality --scope release [--areas continuity] [--build packaged --app <chemin>]");
// `--scope release --areas continuity`: the release orchestrator's dev-build pass, the continuity screens alone.
const continuityOnly = scope === "release" && arg("areas") === "continuity";
if (scope === "release" && ((arg("areas") !== undefined && !continuityOnly) || process.argv.includes("--full"))) fail("--scope release rejoue toutes les zones, les deux niveaux : sans --areas (sauf continuity) ni --full.");
const tiers = scope === "release" || process.argv.includes("--full") ? "merge,release" : "merge";

// Packaged: a built app, only in the dedicated user (packaged.ts), refused before the lock or any launch.
const build = arg("build") ?? "dev";
const app = arg("app");
if (build !== "dev" && build !== "packaged") fail("--build dev ou --build packaged.");
if (build === "dev" && app !== undefined) fail("--app va seulement avec --build packaged.");
if (build === "packaged" && (app === undefined || scope !== "release")) fail("--build packaged demande --app <chemin> et --scope release.");
const pack = build === "packaged" ? { app: path.resolve(app!), version: "" } : undefined;
if (pack) {
  const refusal = packagedGuard(os.userInfo().username, pack.app, os.homedir());
  if (refusal) {
    console.error(refusal);
    process.exit(2);
  }
  try {
    pack.version = appVersion(pack.app);
  } catch (e) {
    fail(`Version illisible pour ${pack.app} : ${e instanceof Error ? e.message : String(e)}`);
  }
}

const map: Record<string, string[]> = JSON.parse(fs.readFileSync(path.join(APP, "quality/areas.json"), "utf8"));
const known = Object.keys(map);
const override = arg("areas");
let areas: string[];
let unmapped: string[] = [];
if (continuityOnly) {
  areas = [];
} else if (scope === "release") {
  areas = known;
} else if (override !== undefined) {
  areas = override === "none" ? [] : override.split(",");
  const bad = areas.filter((a) => !known.includes(a));
  if (bad.length) fail(`Zone inconnue : ${bad.join(", ")}. Zones connues : ${known.join(", ")}.`);
} else {
  ({ areas, unmapped } = areasFor(git("diff", "--name-only", "main...HEAD").split("\n").filter(Boolean), map));
}

// What the build bundles (scripts/ui.sh, vite.config.ts): core and shared go into the UI bundles and actors, locales into
// the build, package.json's version into __RESSAC_VERSION__. host and the kernel run from source in the dev build.
const BUILT = ["src", "ui", "chrome", "core", "shared", "locales", "package.json"].map((p) => `apps/firefox/${p}`);
const lastSource = Number(git("log", "-1", "--format=%ct", "main..HEAD", "--", ...BUILT) || 0);
const replays = areas.length > 0 || continuityOnly;
if (!pack && replays && !buildIsFresh(buildTime(), lastSource)) fail("Le build est absent ou plus ancien que la branche : lance build:ui d'abord.");

const root = qualityRoot();
fs.mkdirSync(root, { recursive: true });
const release = lockOrRefuse(root);
// Packaged: the user's machine is never wiped (machine.ts); each session's reaper still ends the Ressac it started.
const stopReaper = !pack && replays ? reapRun(process.pid, path.join(root, "run.lock")) : () => {};
try {
  const dir = runDir(root, git("branch", "--show-current") || "detached", new Date());
  fs.mkdirSync(dir, { recursive: true });
  let code = 0;
  let results: ReturnType<typeof readResults> = [];
  let failedLaunch: string | null = null;
  const json = path.join(dir, "vitest.json");
  const vitest = (extra: string[]) => spawnSync("npx", ["vitest", "run", "-c", "vitest.quality.config.ts", "--reporter=default", "--reporter=json", `--outputFile.json=${json}`, ...(continuityOnly ? ["quality/continuity/"] : []), ...extra], {
    cwd: APP,
    stdio: "inherit",
    env: { ...process.env, RESSAC_QUALITY_AREAS: areas.join(","), RESSAC_QUALITY_TIERS: tiers, RESSAC_QUALITY_RUN_DIR: dir, ...(pack ? { RESSAC_QUALITY_BUILD: "packaged", RESSAC_QUALITY_APP: pack.app } : {}) },
  }).status ?? 1;
  const report = (): Report | null => {
    try {
      return JSON.parse(fs.readFileSync(json, "utf8"));
    } catch {
      return null;
    }
  };
  // The journeys share one quality machine (session.ts): a leftover of an interrupted run goes first, this run's at the end (finally).
  if (replays) {
    if (!pack) wipeMachine();
    code = vitest([]);
    const first = report();
    failedLaunch = launchError(first, code);
    results = fillMissing(readResults(dir), first);
    const failed = results.filter((r) => r.status === "broken");
    if (!failedLaunch && failed.length) {
      // One retry of the failed journeys only: a pass the second time is "flaky".
      // A journey that died before record() leaves no results.jsonl: fillMissing already counted it.
      if (fs.existsSync(path.join(dir, "results.jsonl"))) fs.renameSync(path.join(dir, "results.jsonl"), path.join(dir, "results-first.jsonl"));
      if (fs.existsSync(json)) fs.renameSync(json, path.join(dir, "vitest-first.json"));
      if (!pack) wipeMachine(); // a clean second sample
      vitest(["-t", failed.map((r) => `^${escapeRegExp(r.id)}$`).join("|")]);
      results = merge(results, fillMissing(readResults(dir), report()));
      fs.writeFileSync(path.join(dir, "results.jsonl"), results.map((r) => JSON.stringify(r)).join("\n") + "\n");
      code = results.some((r) => r.status === "broken") ? 1 : 0;
    }
    if (failedLaunch) code = 1;
  }
  const noScript = unscriptedCards(areas, path.join(APP, "quality/journeys"));
  const e2e = e2eCards(areas, path.join(APP, "quality/journeys"));
  const md = recap(results, { branch: git("branch", "--show-current") || "detached", areas, unmapped, map, platform: platformName(), noScript, e2e, launchError: failedLaunch ?? undefined, packaged: pack });
  fs.writeFileSync(path.join(dir, "recap.md"), md);
  // The whole « À tester par toi » section, then a few more lines.
  const lines = md.split("\n");
  const end = lines.findIndex((l, i) => i > lines.indexOf("## À tester par toi") && l.startsWith("## "));
  console.log(lines.slice(0, (end < 0 ? lines.length : end) + 25).join("\n") + `\n\nRecap complet : ${path.join(dir, "recap.md")}`);
  process.exitCode = code;
} finally {
  stopReaper();
  if (!pack && replays) wipeMachine();
  release();
}
