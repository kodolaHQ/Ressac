import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, lstatSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = new URL("../scripts/portable.sh", import.meta.url).pathname;
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "portable-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

// Runs a snippet with the helpers sourced; `uname` picks the Mac branch and the forced Linux one.
const run = (code: string, uname?: string) => {
  try {
    const out = execFileSync("zsh", ["-c", `source ${script}; ${code}`], { encoding: "utf8", env: { ...process.env, ...(uname ? { RESSAC_UNAME: uname } : {}) } });
    return { out, status: 0 };
  } catch (e) {
    const err = e as { stdout: string; status: number };
    return { out: err.stdout, status: err.status };
  }
};
const unames = [undefined, "Linux"];

describe.each(unames)("portable helpers (uname %s)", (uname) => {
  // sha256("abc")
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  // sha256_check works on Linux only where sha256sum exists; skip that arm on a Mac without it.
  it("sha256_check accepts the right hash and rejects a wrong one", () => {
    const f = path.join(tmp(), "f");
    writeFileSync(f, "abc");
    if (uname === "Linux") {
      try { execFileSync("sha256sum", [f]); } catch { return; }
    }
    expect(run(`sha256_check ${abc} ${f}`, uname).status).toBe(0);
    expect(run(`sha256_check ${"0".repeat(64)} ${f}`, uname).status).toBe(1);
  });
  it("file_size prints the byte count", () => {
    const f = path.join(tmp(), "f");
    writeFileSync(f, "abc");
    if (uname === "Linux") return; // `stat -c` is GNU only
    expect(run(`file_size ${f}`, uname).out.trim()).toBe("3");
  });
});

describe("portable helpers", () => {
  it("sed_inplace rewrites the file and leaves no backup", () => {
    const d = tmp();
    writeFileSync(path.join(d, "f"), "a\n");
    expect(run(`sed_inplace 's/a/b/' ${d}/f`).status).toBe(0);
    expect(readFileSync(path.join(d, "f"), "utf8")).toBe("b\n");
    expect(readdirSync(d)).toEqual(["f"]);
  });
  it("copy_tree keeps a symlink and the executable bit", () => {
    const d = tmp();
    mkdirSync(`${d}/src`);
    writeFileSync(`${d}/src/run`, "#!/bin/sh\n");
    chmodSync(`${d}/src/run`, 0o755);
    symlinkSync("run", `${d}/src/link`);
    expect(run(`copy_tree ${d}/src ${d}/dst`).status).toBe(0);
    expect(lstatSync(`${d}/dst/link`).isSymbolicLink()).toBe(true);
    expect(statSync(`${d}/dst/run`).mode & 0o111).toBeTruthy();
  });
  it("leak_check fails loudly on a missing app, sha256_check on an empty hash", () => {
    const d = tmp();
    writeFileSync(`${d}/f`, "abc");
    expect(run(`leak_check ${d}/nope /x 2>&1`).out).toContain("not a directory");
    expect(run(`leak_check ${d}/nope /x 2>/dev/null`).status).toBe(2);
    expect(run(`sha256_check "" ${d}/f`).status).not.toBe(0);
  });
  it("leak_check names the files holding a build-machine path", () => {
    const d = tmp();
    mkdirSync(`${d}/app`);
    writeFileSync(`${d}/app/clean`, "nothing here");
    expect(run(`leak_check ${d}/app /home/runner/work`)).toEqual({ out: "", status: 0 });
    writeFileSync(`${d}/app/bin`, Buffer.from("\0\0x/home/runner/work/y\0"));
    const r = run(`leak_check ${d}/app /nope /home/runner/work`);
    expect(r.status).toBe(1);
    expect(r.out.trim()).toBe(`${d}/app/bin`);
  });
});
