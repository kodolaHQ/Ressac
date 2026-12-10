import { expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildTime } from "../../quality/paths.ts";

test("the dev build's end is read from this platform's object folder: dist/bin on Linux, the bundle on macOS", () => {
  const engine = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-engine-"));
  const touch = (rel: string, s: number) => {
    const f = path.join(engine, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "{}");
    fs.utimesSync(f, s, s);
  };
  touch("obj-aarch64-apple-darwin/dist/Ressac.app/Contents/Resources/distribution/policies.json", 3000);
  touch("obj-x86_64-pc-linux-gnu/dist/bin/distribution/policies.json", 2000);
  touch("obj-aarch64-unknown-linux-gnu/dist/bin/distribution/policies.json", 1000);
  touch("obj-x86_64-pc-windows-msvc/dist/bin/distribution/policies.json", 4000);
  expect(buildTime(engine, "win32", "x64")).toBe(4000);
  expect(buildTime(engine, "linux", "x64")).toBe(2000);
  expect(buildTime(engine, "linux", "arm64")).toBe(1000);
  expect(buildTime(engine, "darwin", "arm64")).toBe(3000);
  fs.rmSync(path.join(engine, "obj-x86_64-pc-linux-gnu"), { recursive: true });
  // Another platform's build never stands in for this one's.
  expect(buildTime(engine, "linux", "x64")).toBeNull();
  expect(buildTime(path.join(engine, "none"), "linux", "x64")).toBeNull();
  fs.rmSync(engine, { recursive: true, force: true });
});
