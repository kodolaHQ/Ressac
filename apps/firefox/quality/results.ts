import fs from "node:fs";
import path from "node:path";
import { it } from "vitest";
import { screenArea, screenOf } from "./continuity/screen-areas.ts";
import { Unverified } from "./util.ts";

export type Status = "ok" | "flaky" | "broken" | "unverified" | "to-accept";
export type Result = { id: string; area: string; status: Status; reason?: string; shots: string[]; changed?: number };

export function record(r: Result): void {
  const dir = process.env.RESSAC_QUALITY_RUN_DIR;
  if (dir) fs.appendFileSync(path.join(dir, "results.jsonl"), JSON.stringify(r) + "\n");
}

export function readResults(dir: string): Result[] {
  const file = path.join(dir, "results.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

/** A pass that failed with no broken journey to show for it (a file that does not load, a runner that died) is broken itself: its ok lines alone would read green. */
export function failedPass(dir: string, reason: string): void {
  if (readResults(dir).some((r) => r.status === "broken")) return;
  fs.appendFileSync(path.join(dir, "results.jsonl"), JSON.stringify({ id: "passe", area: "passe", status: "broken", reason, shots: [] } satisfies Result) + "\n");
}

// The runner's one retry: failed then passed is flaky, failed twice stays broken (second run's reason), failed then unverified keeps both reasons.
export function merge(first: Result[], retry: Result[]): Result[] {
  return first.map((r) => {
    if (r.status !== "broken") return r;
    const again = retry.find((x) => x.id === r.id);
    if (!again) return r;
    if (again.status === "ok") return { ...again, status: "flaky" };
    if (again.status === "unverified") return { ...again, reason: `1er essai : ${r.reason ?? "échec"} ; 2e : ${again.reason ?? "non vérifié"}`, shots: [...r.shots, ...again.shots] };
    return again;
  });
}

type Assertion = { title: string; status: string; failureMessages?: string[] };
export type Report = { numTotalTests?: number; testResults?: { status: string; message?: string; assertionResults?: Assertion[] }[] };

// A journey that timed out or crashed never reached record(): vitest's report is the only witness, so it becomes broken here.
export function fillMissing(results: Result[], report: Report | null): Result[] {
  const out = [...results];
  for (const t of report?.testResults ?? []) {
    for (const a of t.assertionResults ?? []) {
      if (a.status !== "failed") continue;
      const seen = out.findIndex((r) => r.id === a.title);
      if (seen >= 0 && out[seen]!.status === "broken") continue;
      // Vitest says failed but a later record says ok (a timed-out fn that finished afterwards): vitest wins.
      if (seen >= 0) out.splice(seen, 1);
      const why = (a.failureMessages ?? [])[0]?.split("\n")[0];
      out.push({ id: a.title, area: screenArea(screenOf(a.title) ?? "") ?? a.title.split("/")[0]!, status: "broken", reason: `aucun résultat (délai dépassé ou plantage)${why ? ` : ${why}` : ""}`, shots: [] });
    }
  }
  return out;
}

// A non-zero exit that broken journeys do not explain (config, suite load, afterAll, nothing collected) is a failed launch, not a verdict. null = nothing odd.
export function launchError(report: Report | null, code: number): string | null {
  if (code === 0) return null;
  if (!report) return `vitest a quitté avec le code ${code} sans rapport`;
  const files = report.testResults ?? [];
  const bad = files.find((f) => f.status === "failed" && !(f.assertionResults ?? []).some((a) => a.status === "failed"));
  if (bad) return (bad.message ?? "").split("\n").find((l) => l.trim()) ?? `erreur de suite (code ${code})`;
  if (!report.numTotalTests) return "aucun test collecté";
  return null;
}

export type Ctx = { shots: string[]; session?: { shot(name: string): Promise<string> } };

// A journey is a vitest test named by its id; it records ok, or broken with the failure message and a screenshot when a session exists.
// `fn` sets ctx.session once opened, and may return an unverified reason (French) instead of asserting.
// A run (RESSAC_QUALITY_AREAS set) skips the journeys of the areas it does not replay.
// A release-tier journey outside a release pass still runs as a passing test that records « Pas vérifié », so the recap shows it.
export const RELEASE_SKIP = "passage de release";
export function runsTier(tier: "release" | undefined, tiers: string | undefined): boolean {
  return tier !== "release" || tiers === undefined || tiers.split(",").includes("release");
}

export function journey(id: string, area: string, opts: { timeout: number; tier?: "release" }, fn: (ctx: Ctx) => Promise<string | void>): void {
  const areas = process.env.RESSAC_QUALITY_AREAS;
  (areas !== undefined && !areas.split(",").includes(area) ? it.skip : it)(id, { timeout: opts.timeout }, async () => {
    const ctx: Ctx = { shots: [] };
    if (!runsTier(opts.tier, process.env.RESSAC_QUALITY_TIERS)) return record({ id, area, status: "unverified", reason: RELEASE_SKIP, shots: [] });
    try {
      const unverified = await fn(ctx);
      record(unverified ? { id, area, status: "unverified", reason: unverified, shots: ctx.shots } : { id, area, status: "ok", shots: ctx.shots });
    } catch (e) {
      if (e instanceof Unverified) return record({ id, area, status: "unverified", reason: e.message, shots: ctx.shots });
      const dir = process.env.RESSAC_QUALITY_RUN_DIR;
      try {
        if (ctx.session && dir) ctx.shots.push(path.relative(dir, await ctx.session.shot(`${id.replaceAll("/", "-")}-echec`)));
      } catch {
        // no screenshot beats hiding the failure
      }
      record({ id, area, status: "broken", reason: e instanceof Error ? e.message : String(e), shots: ctx.shots });
      throw e;
    }
  });
}
