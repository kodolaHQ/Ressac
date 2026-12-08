// `node quality/run.ts --scope branch [--areas a,b|none]` (Node strips the types).
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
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

function buildTime(): number | null {
  const obj = fs.readdirSync(path.join(APP, "engine")).find((d) => d.startsWith("obj-"));
  if (!obj) return null;
  try {
    return Math.floor(fs.statSync(path.join(APP, "engine", obj, "dist/Ressac.app")).mtimeMs / 1000);
  } catch {
    return null;
  }
}

function takeLock(root: string): () => void {
  const lock = path.join(root, "run.lock");
  try {
    const pid = Number(fs.readFileSync(lock, "utf8"));
    try {
      process.kill(pid, 0);
      fail(`Une passe qualité tourne déjà (pid ${pid}). Attends qu'elle finisse.`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EPERM") fail(`Une passe qualité tourne déjà (pid ${pid}). Attends qu'elle finisse.`);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  fs.writeFileSync(lock, String(process.pid));
  return () => fs.rmSync(lock, { force: true });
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

const lastSource = Number(git("log", "-1", "--format=%ct", "main...HEAD", "--", "apps/firefox/src", "apps/firefox/ui", "apps/firefox/chrome") || 0);
if (areas.length > 0 && !buildIsFresh(buildTime(), lastSource)) fail("Le build est absent ou plus ancien que la branche : lance build:ui d'abord.");

const root = qualityRoot();
fs.mkdirSync(root, { recursive: true });
const release = takeLock(root);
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
