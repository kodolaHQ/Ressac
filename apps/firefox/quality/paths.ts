import fs from "node:fs";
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
