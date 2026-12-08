// `node quality/run.ts --scope branch [--areas a,b|none]` (Node strips the types).
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { takeLock } from "./lock.ts";
import { areasFor, buildIsFresh } from "./areas.ts";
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

// The omni jars are what build:ui rewrites; the .app directory's own mtime does not move.
function buildTime(): number | null {
  const engine = path.join(APP, "engine");
  if (!fs.existsSync(engine)) return null;
  const times = fs.readdirSync(engine).filter((d) => d.startsWith("obj-")).flatMap((obj) =>
    ["Contents/Resources/omni.ja", "Contents/Resources/browser/omni.ja"].flatMap((j) => {
      try {
        return [Math.floor(fs.statSync(path.join(engine, obj, "dist/Ressac.app", j)).mtimeMs / 1000)];
      } catch {
        return [];
      }
    }),
  );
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
  if (areas.length > 0) {
    code = spawnSync("npx", ["vitest", "run", "-c", "vitest.quality.config.ts"], {
      cwd: APP,
      stdio: "inherit",
      env: { ...process.env, RESSAC_QUALITY_AREAS: areas.join(","), RESSAC_QUALITY_RUN_DIR: dir },
    }).status ?? 1;
  }
  // Task 5 replaces this line with the French recap built from results.jsonl.
  const summary = `zones : ${areas.join(", ") || "aucune"} ; hors carte : ${unmapped.join(", ") || "aucun"} ; vitest : ${areas.length ? code : "non lancé"}`;
  fs.writeFileSync(path.join(dir, "summary.txt"), summary + "\n");
  console.log(summary);
  process.exitCode = code;
} finally {
  release();
}
