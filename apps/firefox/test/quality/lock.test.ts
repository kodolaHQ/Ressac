import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { takeLock } from "../../quality/lock.ts";

it("takes over an empty, garbled or dead lock; refuses a live one", () => {
  const lock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lock-")), "run.lock");
  for (const content of ["", "abc", "99999999"]) {
    fs.writeFileSync(lock, content);
    const release = takeLock(lock);
    expect(typeof release).toBe("function");
    expect(fs.readFileSync(lock, "utf8")).toBe(String(process.pid));
    (release as () => void)();
    expect(fs.existsSync(lock)).toBe(false);
  }
  fs.writeFileSync(lock, String(process.pid));
  expect(takeLock(lock)).toBe(process.pid);
});
