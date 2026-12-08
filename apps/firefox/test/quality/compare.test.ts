import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { accept } from "../../quality/continuity/accept.ts";
import { compare } from "../../quality/continuity/compare.ts";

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
  it("copies the named captures (by screen id, both themes, or all) over the references, never the diffs", () => {
    const run = fs.mkdtempSync(path.join(os.tmpdir(), "q-run-"));
    const refs = fs.mkdtempSync(path.join(os.tmpdir(), "q-refs-"));
    fs.mkdirSync(path.join(run, "continuity"));
    for (const f of ["home-light.png", "home-dark.png", "home-light-diff.png", "sidebar-light.png"]) fs.writeFileSync(path.join(run, "continuity", f), f);
    expect(accept(run, ["home"], refs).sort()).toEqual(["home-dark.png", "home-light.png"]);
    expect(fs.readdirSync(refs).sort()).toEqual(["home-dark.png", "home-light.png"]);
    expect(accept(run, ["continuity/sidebar-light"], refs)).toEqual(["sidebar-light.png"]);
    expect(accept(run, ["all"], refs).sort()).toEqual(["home-dark.png", "home-light.png", "sidebar-light.png"]);
    expect(() => accept(run, ["nope"], refs)).toThrow(/nope/);
  });
});
