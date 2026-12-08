import fs from "node:fs";
import path from "node:path";
import { it } from "vitest";

export type Status = "ok" | "flaky" | "broken" | "unverified" | "to-accept";
export type Result = { id: string; area: string; status: Status; reason?: string; shots: string[] };

export function record(r: Result): void {
  const dir = process.env.RESSAC_QUALITY_RUN_DIR;
  if (dir) fs.appendFileSync(path.join(dir, "results.jsonl"), JSON.stringify(r) + "\n");
}

export function readResults(dir: string): Result[] {
  const file = path.join(dir, "results.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

// The runner's one retry: a journey that failed then passed is flaky, one that failed twice stays broken (with the second run's reason).
export function merge(first: Result[], retry: Result[]): Result[] {
  return first.map((r) => {
    if (r.status !== "broken") return r;
    const again = retry.find((x) => x.id === r.id);
    return again ? (again.status === "ok" ? { ...again, status: "flaky" } : again) : r;
  });
}

// A journey is a vitest test named by its id; it records ok, or broken with the failure message. `fn` may return an unverified reason (French) instead of asserting.
export function journey(id: string, area: string, opts: { timeout: number }, fn: (shots: string[]) => Promise<string | void>): void {
  it(id, { timeout: opts.timeout }, async () => {
    const shots: string[] = [];
    try {
      const unverified = await fn(shots);
      record(unverified ? { id, area, status: "unverified", reason: unverified, shots } : { id, area, status: "ok", shots });
    } catch (e) {
      record({ id, area, status: "broken", reason: e instanceof Error ? e.message : String(e), shots });
      throw e;
    }
  });
}
