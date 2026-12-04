import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// A text scan of the release workflow (no YAML parser): the guards on the job that holds the Apple secrets.
const yml = readFileSync(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
const lines = yml.split("\n");

/** The lines of one job, from its `  name:` line to the next job. */
function job(name: string): string[] {
  const start = lines.indexOf(`  ${name}:`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  const end = lines.findIndex((l, i) => i > start && /^ {2}\S/.test(l));
  return lines.slice(start, end < 0 ? undefined : end);
}

/** A job's steps, each as its lines. */
function steps(jobLines: string[]): string[][] {
  const out: string[][] = [];
  for (const l of jobLines) {
    if (/^ {6}- /.test(l)) out.push([l]);
    else if (out.length && (/^ {8}/.test(l) || l.trim() === "")) out.at(-1)!.push(l);
  }
  return out;
}

/** The shell of every `run:` in these lines, block scalars included. */
function runs(block: string[]): string[] {
  const out: string[] = [];
  block.forEach((l, i) => {
    const m = /^(\s*)(?:- )?run: ?(.*)$/.exec(l);
    if (!m) return;
    if (!/^[|>]-?$/.test(m[2]!)) return void out.push(m[2]!);
    const indent = m[1]!.length + (l.includes("- run:") ? 2 : 0);
    const body: string[] = [];
    for (const b of block.slice(i + 1)) {
      if (b.trim() !== "" && b.length - b.trimStart().length <= indent) break;
      body.push(b.slice(indent + 2));
    }
    out.push(body.join("\n"));
  });
  return out;
}

const sign = job("sign");
const signAt = lines.indexOf("  sign:");
const outsideSign = [...lines.slice(0, signAt), ...lines.slice(signAt + sign.length)].join("\n");

describe("release workflow", () => {
  it("is started by hand only", () => {
    const on = lines.slice(lines.indexOf("on:") + 1, lines.findIndex((l, i) => i > lines.indexOf("on:") && /^\S/.test(l)));
    expect(on.filter((l) => /^ {2}\S/.test(l))).toEqual(["  workflow_dispatch:"]);
  });

  it("pins every action by commit, and the sign job uses only actions/", () => {
    const uses = lines.filter((l) => /^\s*(- )?uses:/.test(l)).map((l) => l.replace(/^\s*(- )?uses:\s*/, "").replace(/\s+#.*$/, ""));
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
    for (const l of sign.filter((l) => /^\s*(- )?uses:/.test(l))) expect(l).toMatch(/uses: actions\//);
  });

  it("runs no package manager, Go or download in the sign job", () => {
    const shell = runs(sign).join("\n");
    expect(shell.length).toBeGreaterThan(0);
    for (const bad of ["pnpm", "npm ", "npx", "go ", "curl", "wget"]) expect(shell, bad).not.toContain(bad);
  });

  it("keeps the signing secrets in the sign job, behind the release environment", () => {
    expect(sign).toContain("    environment: release");
    expect(sign.join("\n")).toContain("RESSAC_UPDATE_KEY");
    expect(sign.join("\n")).toContain("DEVELOPER_ID_");
    expect(outsideSign).not.toContain("RESSAC_UPDATE_KEY");
    expect(outsideSign).not.toContain("DEVELOPER_ID_");
  });

  it("builds only a tag, and the later jobs check out the commit build resolved", () => {
    const ref = (j: string) => job(j).filter((l) => /^\s+ref:/.test(l)).map((l) => l.trim());
    expect(ref("build")).toEqual(["ref: refs/tags/${{ inputs.tag }}"]);
    expect(job("build").join("\n")).toContain("sha: ${{ steps.version.outputs.sha }}");
    for (const j of ["vm-driver", "sign"]) {
      expect(ref(j), j).toEqual(["ref: ${{ needs.build.outputs.sha }}"]);
      expect(job(j).find((l) => /^ {4}needs:/.test(l)), j).toMatch(/\bbuild\b/);
    }
  });

  it("keeps the self-hosted box to the build job, and never runs GitHub's machine cleanup there", () => {
    for (const j of ["vm-driver", "sign"]) expect(job(j).join("\n")).not.toContain("self-hosted");
    const build = steps(job("build"));
    const step = (needle: string) => build.find((s) => s.join("\n").includes(needle))!.join("\n");
    for (const n of ["jlumbroso/free-disk-space", "name: Swap", "name: Tools"])
      expect(step(n)).toContain("if: runner.environment == 'github-hosted'");
  });

  it("on our box, resets the kept engine before importing; a release also clears ignored files and the checkout", () => {
    const build = steps(job("build"));
    const at = (needle: string) => build.findIndex((s) => s.join("\n").includes(needle));
    const reset = build[at("name: Reset the kept engine")]!.join("\n");
    expect(reset).toContain("if: runner.environment == 'self-hosted'");
    expect(reset).toContain("git -C engine reset -q --hard");
    expect(reset).toMatch(/\*-ci\*.*clean -qffd;.*else git -C engine clean -qffdx/);
    expect(at("name: Reset the kept engine")).toBeGreaterThan(at("name: Download Firefox"));
    expect(at("name: Reset the kept engine")).toBeLessThan(at("name: Import patches"));
    const clean = build[at("name: Clean the checkout")]!.join("\n");
    expect(clean).toContain("if: runner.environment == 'self-hosted' && !contains(inputs.tag, '-ci')");
    expect(clean).toContain("git clean -qffdx -e apps/firefox/engine");
    expect(at("name: Clean the checkout")).toBeLessThan(at("name: Install"));
  });

  it("names each run after its tag (release:finish checks it)", () => {
    expect(lines).toContain("run-name: Release ${{ inputs.tag }}");
  });

  it("skips the feed check in the Stage step (release:finish runs it from the Mac)", () => {
    const stage = steps(job("build")).find((st) => st.some((l) => l.includes("name: Stage")));
    expect(stage?.join("\n")).toContain('RESSAC_SKIP_FEED_CHECK: "1"');
  });

  it("refuses a release tag that is not on main", () => {
    const build = steps(job("build"));
    const st = build.find((s) => s.some((l) => l.includes("name: Tag is on main")))!;
    expect(st.join("\n")).toContain("if: ${{ !contains(inputs.tag, '-ci') }}");
    expect(runs(st).join("\n")).toContain("git merge-base --is-ancestor HEAD origin/main");
    expect(runs(st).join("\n")).not.toContain("${{");
    expect(job("build").join("\n")).toContain("fetch-depth: 0");
  });

  describe("the tag check", () => {
    const build = steps(job("build"));
    const checkout = build.findIndex((s) => s.some((l) => l.includes("uses: actions/checkout@")));
    const check = build[checkout + 1]!;
    const tmp = mkdtempSync(path.join(os.tmpdir(), "ressac-release-wf-"));
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));
    mkdirSync(`${tmp}/apps/firefox`, { recursive: true });
    writeFileSync(`${tmp}/apps/firefox/package.json`, JSON.stringify({ version: "0.1.35" }));
    // The step outputs the checked-out commit: a repo with one commit stands for the checkout.
    spawnSync("git", ["init", "-q"], { cwd: tmp });
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], { cwd: tmp });
    const run = (tag: string) =>
      spawnSync("bash", ["-e", "-c", runs(check).join("\n")], { cwd: tmp, env: { ...process.env, TAG: tag, GITHUB_OUTPUT: `${tmp}/out` } }).status;

    it("is the first step after checkout, fed the tag through the environment", () => {
      expect(checkout).toBeGreaterThan(-1);
      expect(check.join("\n")).toContain("TAG: ${{ inputs.tag }}");
      expect(runs(check).join("\n")).not.toContain("${{");
    });

    it.each([
      ["v0.1.35", 0],
      ["v0.1.35-ci1", 0],
      ["v0.1.35-ci42", 0],
      ["v0.1.34", 1],
      ["v0.1.35-rc", 1],
      ["v0.1.35-ci", 1],
      ["v0x1x35", 1],
      ["0.1.35", 1],
    ])("%s → exit %i", (tag, code) => expect(run(tag)).toBe(code));

    it("outputs the commit it checked", () => {
      rmSync(`${tmp}/out`, { force: true });
      expect(run("v0.1.35")).toBe(0);
      expect(readFileSync(`${tmp}/out`, "utf8")).toMatch(/^sha=[0-9a-f]{40}$/m);
    });
  });
});
