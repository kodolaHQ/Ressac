// `node quality/run.ts --scope branch [--areas a,b|none]` (Node strips the types).
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { takeLock } from "./lock.ts";
import { areasFor, buildIsFresh } from "./areas.ts";
import { recap } from "./recap.ts";
import { merge, readResults } from "./results.ts";
import { APP, REPO, qualityRoot, runDir } from "./paths.ts";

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

if (arg("scope") !== "branch") fail("Usage : quality --scope branch [--areas a,b|none]");

const map: Record<string, string[]> = JSON.parse(fs.readFileSync(path.join(APP, "quality/areas.json"), "utf8"));
const known = Object.keys(map);
const override = arg("areas");
let areas: string[];
let unmapped: string[] = [];
if (override !== undefined) {
  areas = override === "none" ? [] : override.split(",");
  const bad = areas.filter((a) => !known.includes(a));
  if (bad.length) fail(`Zone inconnue : ${bad.join(", ")}. Zones connues : ${known.join(", ")}.`);
} else {
  ({ areas, unmapped } = areasFor(git("diff", "--name-only", "main...HEAD").split("\n").filter(Boolean), map));
}

// host/core/shared/kernel changes need no build (the dev build runs them from source), hence only src ui chrome.
const lastSource = Number(git("log", "-1", "--format=%ct", "main..HEAD", "--", "apps/firefox/src", "apps/firefox/ui", "apps/firefox/chrome") || 0);
if (areas.length > 0 && !buildIsFresh(buildTime(), lastSource)) fail("Le build est absent ou plus ancien que la branche : lance build:ui d'abord.");

const root = qualityRoot();
fs.mkdirSync(root, { recursive: true });
const release = lockOrRefuse(root);
try {
  const dir = runDir(root, git("branch", "--show-current") || "detached", new Date());
  fs.mkdirSync(dir, { recursive: true });
  let code = 0;
  let results: ReturnType<typeof readResults> = [];
  const vitest = (extra: string[]) => spawnSync("npx", ["vitest", "run", "-c", "vitest.quality.config.ts", ...extra], {
    cwd: APP,
    stdio: "inherit",
    env: { ...process.env, RESSAC_QUALITY_AREAS: areas.join(","), RESSAC_QUALITY_RUN_DIR: dir },
  }).status ?? 1;
  if (areas.length > 0) {
    code = vitest([]);
    results = readResults(dir);
    const failed = results.filter((r) => r.status === "broken");
    if (failed.length) {
      // One retry of the failed journeys only: a pass the second time is "flaky".
      fs.renameSync(path.join(dir, "results.jsonl"), path.join(dir, "results-first.jsonl"));
      vitest(["-t", failed.map((r) => r.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")]);
      results = merge(results, readResults(dir));
      fs.writeFileSync(path.join(dir, "results.jsonl"), results.map((r) => JSON.stringify(r)).join("\n") + "\n");
      code = results.some((r) => r.status === "broken") ? 1 : 0;
    }
  }
  const noScript = areas.filter((a) => !results.some((r) => r.area === a));
  const md = recap(results, { branch: git("branch", "--show-current") || "detached", areas, unmapped, platform: process.platform === "darwin" ? "mac" : process.platform, noScript });
  fs.writeFileSync(path.join(dir, "recap.md"), md);
  console.log(md.split("\n").slice(0, 25).join("\n") + `\n\nRecap complet : ${path.join(dir, "recap.md")}`);
  process.exitCode = code;
} finally {
  release();
}
