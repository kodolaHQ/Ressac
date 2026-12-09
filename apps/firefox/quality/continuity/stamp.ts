// Node-safe (accept.ts runs under plain node): what a reference image was taken on.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP } from "../paths.ts";

export type Stamp = { firefox: string; os: string };
/** meta.json: the latest accept's stamp, and the stamp of each reference file (a partial accept must not re-stamp the others). */
export type Meta = Stamp & { files?: Record<string, Stamp> };

/** `Milestone=` of the build's platform.ini (the dev build under engine dist folder), "?" when there is no build. */
function engineVersion(): string {
  const engine = path.join(APP, "engine");
  const objs = fs.existsSync(engine) ? fs.readdirSync(engine).filter((d) => d.startsWith("obj-")) : [];
  const inis = objs.flatMap((o) => ["dist/Ressac.app/Contents/Resources/platform.ini", "dist/bin/platform.ini"].map((rel) => path.join(engine, o, rel))).filter((f) => fs.existsSync(f));
  // Newest build wins, as in run.ts.
  inis.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return inis[0] ? (/^Milestone=(.+)$/m.exec(fs.readFileSync(inis[0], "utf8"))?.[1]?.trim() ?? "?") : "?";
}

export function currentStamp(): Stamp {
  const osVersion = process.platform === "darwin" ? execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim() : os.release();
  return { firefox: engineVersion(), os: osVersion };
}

export const readMeta = (refs: string): Meta | undefined => {
  try {
    return JSON.parse(fs.readFileSync(path.join(refs, "meta.json"), "utf8")) as Meta;
  } catch {
    return undefined;
  }
};

/** Why a changed screen is expected (references taken on another engine or system, or before stamps existed); undefined when the stamps match. */
export function stampReason(ref: Stamp | undefined, now: Stamp): string | undefined {
  if (!ref) return "nouvelles références attendues (références sans version)";
  const parts = [ref.firefox !== now.firefox && ref.firefox !== "?" && now.firefox !== "?" && `Firefox ${ref.firefox} → ${now.firefox}`, ref.os !== now.os && `système ${ref.os} → ${now.os}`].filter(Boolean);
  return parts.length ? `nouvelles références attendues (${parts.join(", ")})` : undefined;
}

/** Stamps the given reference files with `now`. */
export function writeMeta(refs: string, files: string[], now: Stamp): void {
  const old = readMeta(refs);
  const meta: Meta = { ...now, files: { ...old?.files } };
  for (const f of files) meta.files![f] = now;
  fs.writeFileSync(path.join(refs, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
}
