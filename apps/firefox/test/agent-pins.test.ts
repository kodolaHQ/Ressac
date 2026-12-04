import { expect, test } from "vitest";
import { AGENT_CLI_PINS } from "../shared/downloads";

const AGENT_CLIS = AGENT_CLI_PINS.arm64;
import { TOOLS_MEASURED_ON } from "../../../packages/kernel/src/kernel";
import { CODEX_SYSTEM_SKILLS } from "../../../packages/kernel/src/workspace/codex-system-skills";

// A CLI bump can add a tool that runs something to Navigateur's lists, or change Codex's own skills: it fails here until
// the tool lists are measured again on the new version (bench/security, the fake-model run: the tools sent to the model,
// the others called) and TOOLS_MEASURED_ON says so, and until the system-skills manifest is regenerated
// (`node --experimental-strip-types scripts/codex-system-skills.mjs`).
test("the pinned Claude and Codex are the versions Navigateur's tool lists were measured on", () => {
  expect(AGENT_CLIS.claude.version, "Claude bumped: re-measure its Navigateur tools, then update TOOLS_MEASURED_ON").toBe(TOOLS_MEASURED_ON.claude);
  expect(AGENT_CLIS.codex.version, "Codex bumped: re-measure its Navigateur tools, then update TOOLS_MEASURED_ON").toBe(TOOLS_MEASURED_ON.codex);
});

test("the Codex system-skills manifest is the pinned Codex's", () => {
  expect(CODEX_SYSTEM_SKILLS.version, "Codex bumped: run scripts/codex-system-skills.mjs").toBe(AGENT_CLIS.codex.version);
  expect(CODEX_SYSTEM_SKILLS.marker).toMatch(/^[0-9a-f]{1,16}$/);
  expect(Object.keys(CODEX_SYSTEM_SKILLS.files).length).toBeGreaterThan(0);
});

test("each architecture pins the same versions, from its own package", () => {
  for (const agent of ["claude", "codex"] as const) {
    expect(AGENT_CLI_PINS.x64[agent].version).toBe(AGENT_CLI_PINS.arm64[agent].version);
    expect(AGENT_CLI_PINS.x64[agent].url).toMatch(/linux-x64/);
    expect(AGENT_CLI_PINS.arm64[agent].url).toMatch(/linux-arm64/);
  }
  expect(AGENT_CLI_PINS.x64.codex.member).toContain("x86_64-unknown-linux-musl");
  expect(AGENT_CLI_PINS.x64.codex.extras?.every((x) => x.member.includes("x86_64"))).toBe(true);
});
