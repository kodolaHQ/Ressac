import { describe, expect, it } from "vitest";
import { areasFor, buildIsFresh } from "../../quality/areas.ts";

const map = { agent: ["chrome/agent/**"], settings: ["ui/components/Settings*.svelte"] };

describe("areasFor", () => {
  it("maps files to areas; an unmapped file runs every area and is named", () => {
    expect(areasFor(["apps/firefox/chrome/agent/host.ts"], map)).toEqual({ areas: ["agent"], unmapped: [] });
    expect(areasFor(["apps/firefox/chrome/agent/host.ts", "apps/firefox/weird/x.ts"], map)).toEqual({ areas: ["agent", "settings"], unmapped: ["apps/firefox/weird/x.ts"] });
    expect(areasFor([], map)).toEqual({ areas: [], unmapped: [] });
  });
  it("ignores files that are not product code", () => {
    expect(areasFor(["docs/x.md", "apps/firefox/test/a.test.ts", "apps/firefox/e2e/b.e2e.ts", "pnpm-lock.yaml", "apps/firefox/chrome/agent/host.ts"], map)).toEqual({ areas: ["agent"], unmapped: [] });
    expect(areasFor(["packages/other/x.ts"], map)).toEqual({ areas: ["agent", "settings"], unmapped: ["packages/other/x.ts"] });
  });
  it("reads apps/firefox paths as relative to the app and packages/ paths as repo-relative", () => {
    const m = { agent: ["chrome/agent/**"], kernel: ["packages/kernel/**"] };
    expect(areasFor(["apps/firefox/chrome/agent/a.ts", "packages/kernel/x.ts"], m)).toEqual({ areas: ["agent", "kernel"], unmapped: [] });
  });
});

describe("buildIsFresh", () => {
  it("refuses a missing or older build", () => {
    expect(buildIsFresh(null, 100)).toBe(false);
    expect(buildIsFresh(99, 100)).toBe(false);
    expect(buildIsFresh(100, 100)).toBe(true);
  });
});

describe("app-root runner files", () => {
  it("select no area and are not unmapped", () => {
    expect(areasFor(["apps/firefox/tsconfig.json", "apps/firefox/vitest.quality.config.ts"], { agent: ["ui/**"] })).toEqual({ areas: [], unmapped: [] });
  });
});
