import fs from "node:fs";
import os from "node:os";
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

describe("qualityRoot and symlinks", () => {
  it("judges real paths", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "q-"));
    const inRepo = path.join(tmp, "into-repo");
    fs.symlinkSync(REPO, inRepo);
    expect(() => qualityRoot({ RESSAC_QUALITY_DIR: path.join(inRepo, "out") })).toThrow(/outside the repo/);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "q-out-"));
    const link = fs.mkdtempSync(path.join(REPO, "apps/firefox/quality/.tmp-"));
    try {
      fs.rmSync(link, { recursive: true });
      fs.symlinkSync(outside, link);
      expect(qualityRoot({ RESSAC_QUALITY_DIR: path.join(link, "out") })).toBe(path.join(link, "out"));
    } finally {
      fs.rmSync(link, { force: true });
    }
  });
});

describe("runDir", () => {
  it("names the run by date and branch, slashes flattened", () => {
    expect(runDir("/r", "feat/x y", new Date("2026-12-08T10:05:09Z"))).toMatch(/^\/r\/runs\/2026-12-08T\d\d-05-09-feat-x-y$/);
  });
});
