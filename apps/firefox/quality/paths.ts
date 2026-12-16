import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultQualityDir } from "./util.ts";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const APP = path.join(REPO, "apps/firefox");

// The deepest existing ancestor's real path, plus the missing tail: the root may not exist yet, and a symlink can hide where it points.
function realDeepest(p: string): string {
  let existing = p;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  return path.join(fs.realpathSync(existing), path.relative(existing, p));
}
const realRepo = () => realDeepest(REPO);

// Screenshots and recaps hold real accounts' screens: they must never land in the (public) repo.
export function qualityRoot(env: Record<string, string | undefined> = process.env): string {
  const root = path.resolve(env.RESSAC_QUALITY_DIR ?? defaultQualityDir());
  const rel = path.relative(realRepo(), realDeepest(root));
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) throw new Error(`RESSAC_QUALITY_DIR must be outside the repo: ${root}`);
  return root;
}

export function runDir(root: string, branch: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replaceAll(":", "-");
  return path.join(root, "runs", `${stamp}-${branch.replace(/[^A-Za-z0-9._-]+/g, "-")}`);
}

/**
 * The dev build's end, in seconds, or null: dev-policy.sh rewrites policies.json as the last step of every build:ui. Only
 * this platform's object folder and dev app (scripts/platform.sh; the Linux folder as e2e/launch.ts's LINUX_OBJ).
 */
export function buildTime(engine = path.join(APP, "engine"), platform: NodeJS.Platform = process.platform, arch = process.env.RESSAC_ARCH ?? os.arch()): number | null {
  const linuxObj = arch === "arm64" || arch === "aarch64" ? "obj-aarch64-unknown-linux-gnu" : "obj-x86_64-pc-linux-gnu";
  const rel = platform === "darwin" ? "obj-aarch64-apple-darwin/dist/Ressac.app/Contents/Resources" : platform === "win32" ? "obj-x86_64-pc-windows-msvc/dist/bin" : `${linuxObj}/dist/bin`;
  const st = fs.statSync(path.join(engine, rel, "distribution/policies.json"), { throwIfNoEntry: false });
  return st ? Math.floor(st.mtimeMs / 1000) : null;
}
