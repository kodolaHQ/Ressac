import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const APP = path.join(REPO, "apps/firefox");

// Screenshots and recaps hold real accounts' screens: they must never land in the (public) repo.
export function qualityRoot(env: Record<string, string | undefined> = process.env): string {
  const root = path.resolve(env.RESSAC_QUALITY_DIR ?? path.join(REPO, "../Ressac-docs/quality"));
  const rel = path.relative(REPO, root);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) throw new Error(`RESSAC_QUALITY_DIR must be outside the repo: ${root}`);
  return root;
}

export function runDir(root: string, branch: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replaceAll(":", "-");
  return path.join(root, "runs", `${stamp}-${branch.replace(/[^A-Za-z0-9._-]+/g, "-")}`);
}
