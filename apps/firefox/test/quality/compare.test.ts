import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { accept } from "../../quality/continuity/accept.ts";
import { compare } from "../../quality/continuity/compare.ts";
import { stampReason } from "../../quality/continuity/stamp.ts";

// A 200×100 light grey image; `line` paints a 60×1 black line at (x, y).
function png(line?: { x: number; y: number }): Buffer {
  const p = new PNG({ width: 200, height: 100 });
  p.data.fill(230);
  if (line) for (let x = line.x; x < line.x + 60; x++) p.data.fill(0, (line.y * 200 + x) * 4, (line.y * 200 + x) * 4 + 3);
  return PNG.sync.write(p);
}

describe("compare", () => {
  it("identical images are the same; a masked change is ignored; a 60 px change is not", () => {
    const a = png();
    expect(compare(a, png(), [])).toMatchObject({ same: true, changedPixels: 0 });
    const changed = png({ x: 20, y: 50 });
    expect(compare(a, changed, [{ x: 10, y: 40, width: 100, height: 20 }]).same).toBe(true);
    const r = compare(a, changed, [{ x: 150, y: 0, width: 50, height: 100 }]);
    expect(r.same).toBe(false);
    expect(r.changedPixels).toBeGreaterThanOrEqual(60);
    expect(PNG.sync.read(r.diff).width).toBe(200);
  });

  it("images of different sizes are never the same", () => {
    const small = new PNG({ width: 100, height: 100 });
    expect(compare(png(), PNG.sync.write(small), []).same).toBe(false);
  });
});

describe("accept", () => {
  function run() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "q-run-"));
    fs.mkdirSync(path.join(dir, "continuity"));
    for (const f of ["home-light.png", "home-dark.png", "home-light-diff.png", "sidebar-light.png", "welcome-light.png"]) fs.writeFileSync(path.join(dir, "continuity", f), f);
    const results = [
      { id: "continuity/home-light", status: "to-accept" },
      { id: "continuity/home-dark", status: "to-accept" },
      { id: "continuity/sidebar-light", status: "broken" },
      { id: "continuity/welcome-light", status: "ok" },
    ];
    fs.writeFileSync(path.join(dir, "results.jsonl"), results.map((r) => JSON.stringify({ area: "x", shots: [], ...r })).join("\n") + "\n");
    return { dir, refs: fs.mkdtempSync(path.join(os.tmpdir(), "q-refs-")) };
  }

  it("copies the named captures (by screen id, both themes) over the references, never the diffs", () => {
    const { dir, refs } = run();
    expect(accept(dir, ["home"], refs).sort()).toEqual(["home-dark.png", "home-light.png"]);
    expect(fs.readdirSync(refs).sort()).toEqual(["home-dark.png", "home-light.png", "meta.json"]);
    expect(() => accept(dir, ["nope"], refs)).toThrow(/nope/);
  });

  it("all takes only the screens to accept, never a broken or ok one", () => {
    const { dir, refs } = run();
    expect(accept(dir, ["all"], refs).sort()).toEqual(["home-dark.png", "home-light.png"]);
  });

  it("a broken screen named on purpose is copied, with a French warning", () => {
    const { dir, refs } = run();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(accept(dir, ["continuity/sidebar-light"], refs)).toEqual(["sidebar-light.png"]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/sidebar-light\.png.*Cassé/));
    warn.mockRestore();
  });
});

describe("stamps", () => {
  const now = { firefox: "163.0", os: "27.0" };
  it("a reference from another engine, or without a stamp, explains itself; the same stamp says nothing", () => {
    expect(stampReason({ firefox: "162.0", os: "27.0" }, now)).toBe("nouvelles références attendues (Firefox 162.0 → 163.0)");
    expect(stampReason(undefined, now)).toBe("nouvelles références attendues (références sans version)");
    expect(stampReason(now, now)).toBeUndefined();
    // No engine build here ("?"): unknown, not a mismatch.
    expect(stampReason({ firefox: "162.0", os: "27.0" }, { firefox: "?", os: "27.0" })).toBeUndefined();
  });
  it("accept stamps only the files it copied", () => {
    const { dir, refs } = (() => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "q-run-"));
      fs.mkdirSync(path.join(dir, "continuity"));
      for (const f of ["a-light.png", "b-light.png"]) fs.writeFileSync(path.join(dir, "continuity", f), f);
      return { dir, refs: fs.mkdtempSync(path.join(os.tmpdir(), "q-refs-")) };
    })();
    accept(dir, ["a"], refs, false, { firefox: "162.0", os: "27.0" });
    accept(dir, ["b"], refs, false, now);
    const meta = JSON.parse(fs.readFileSync(path.join(refs, "meta.json"), "utf8"));
    expect(meta.files).toEqual({ "a-light.png": { firefox: "162.0", os: "27.0" }, "b-light.png": now });
  });
});

describe("accept all confirmation", () => {
  const make = (n: number) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "q-run-"));
    fs.mkdirSync(path.join(dir, "continuity"));
    const ids = Array.from({ length: n }, (_, i) => `s${i}-light`);
    for (const id of ids) fs.writeFileSync(path.join(dir, "continuity", `${id}.png`), id);
    fs.writeFileSync(path.join(dir, "results.jsonl"), ids.map((id) => JSON.stringify({ id: `continuity/${id}`, area: "x", status: "to-accept", shots: [] })).join("\n") + "\n");
    return { dir, refs: fs.mkdtempSync(path.join(os.tmpdir(), "q-refs-")) };
  };
  const stamp = { firefox: "1", os: "1" };
  it("more than 10 screens refuse without yes and say the count; 10 or fewer go through", () => {
    const big = make(11);
    expect(() => accept(big.dir, ["all"], big.refs, false, stamp)).toThrow(/11 écrans.*--yes/);
    expect(accept(big.dir, ["all"], big.refs, true, stamp)).toHaveLength(11);
    const small = make(10);
    expect(accept(small.dir, ["all"], small.refs, false, stamp)).toHaveLength(10);
  });
});
