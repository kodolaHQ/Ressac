import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO, qualityRoot, runDir } from "../../quality/paths.ts";

describe("qualityRoot", () => {
  it("is never inside the repo", () => {
    expect(() => qualityRoot({ RESSAC_QUALITY_DIR: path.join(REPO, "apps/firefox/quality/out") })).toThrow(/outside the repo/);
    expect(qualityRoot({})).toBe(path.resolve(REPO, "../Ressac-docs/quality"));
  });
  it("takes an absolute override", () => {
    expect(qualityRoot({ RESSAC_QUALITY_DIR: "/somewhere/else" })).toBe("/somewhere/else");
  });
});

describe("runDir", () => {
  it("names the run by date and branch, slashes flattened", () => {
    expect(runDir("/r", "feat/x y", new Date("2026-12-08T10:05:09Z"))).toMatch(/^\/r\/runs\/2026-12-08T\d\d-05-09-feat-x-y$/);
  });
});
