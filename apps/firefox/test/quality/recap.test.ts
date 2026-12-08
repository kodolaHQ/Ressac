import { describe, expect, it } from "vitest";
import { noScriptAreas, recap } from "../../quality/recap.ts";
import { fillMissing, launchError, merge, type Result } from "../../quality/results.ts";

describe("recap", () => {
  it("the recap leads with what Thomas must do, then each status", () => {
    const md = recap([
      { id: "agent/answers", area: "agent", status: "broken", reason: "pas de réponse en 6 min", shots: ["a.png"] },
      { id: "settings/about", area: "settings", status: "to-accept", shots: ["before.png", "after.png"] },
      { id: "sync/join", area: "sync", status: "unverified", reason: "site refuse un navigateur piloté", shots: [] },
      { id: "navigation/tabs", area: "navigation", status: "flaky", shots: [] },
    ], { branch: "b", areas: ["agent"], unmapped: ["weird/x.ts"], platform: "mac" });
    expect(md.indexOf("À tester par toi")).toBeLessThan(md.indexOf("Cassé"));
    for (const s of ["Cassé", "Changement à valider", "Pas vérifié", "OK (instable)", "weird/x.ts", "![](a.png)"]) expect(md).toContain(s);
  });
});

describe("merge", () => {
  const r = (id: string, status: Result["status"]): Result => ({ id, area: "a", status, shots: [] });
  it("fail then pass is flaky, fail twice stays broken, passes are untouched", () => {
    const out = merge([r("x", "broken"), r("y", "broken"), r("z", "ok")], [r("x", "ok"), r("y", "broken")]);
    expect(out.map((o) => o.status)).toEqual(["flaky", "broken", "ok"]);
  });
});

describe("report handling", () => {
  const rep = (a: { title: string; status: string; failureMessages?: string[] }[], file = "passed", message?: string) => ({ numTotalTests: a.length, testResults: [{ status: file, message, assertionResults: a }] });
  it("a failed test with no record becomes broken, a recorded or skipped one is left alone", () => {
    const out = fillMissing([{ id: "agent/b", area: "agent", status: "ok", shots: [] }], rep([{ title: "agent/a", status: "failed", failureMessages: ["Error: timeout\n at x"] }, { title: "agent/b", status: "failed" }, { title: "agent/c", status: "skipped" }]));
    expect(out.map((r) => r.id)).toEqual(["agent/b", "agent/a"]);
    expect(out[1]).toMatchObject({ status: "broken", area: "agent" });
    expect(out[1]!.reason).toContain("aucun résultat (délai dépassé ou plantage) : Error: timeout");
  });
  it("launchError tells a failed launch from failed journeys", () => {
    expect(launchError(rep([]), 0)).toBeNull();
    expect(launchError(rep([{ title: "a/b", status: "failed" }], "failed"), 1)).toBeNull();
    expect(launchError(rep([{ title: "a/b", status: "passed" }], "failed", "\nError: afterAll boom"), 1)).toBe("Error: afterAll boom");
    expect(launchError(rep([]), 1)).toBe("aucun test collecté");
    expect(launchError(null, 1)).toContain("sans rapport");
  });
  it("the recap opens with the failed launch", () => {
    expect(recap([], { branch: "b", areas: ["agent"], unmapped: [], platform: "mac", launchError: "boom" })).toContain("Le lancement a échoué : boom — rien n'a été vérifié pour ces zones");
  });
  it("fail then unverified keeps both reasons", () => {
    const out = merge([{ id: "x", area: "a", status: "broken", reason: "r1", shots: [] }], [{ id: "x", area: "a", status: "unverified", reason: "r2", shots: [] }]);
    expect(out[0]).toMatchObject({ status: "unverified", reason: "1er essai : r1 ; 2e : r2" });
  });
});

describe("continuity in the recap", () => {
  it("screens do not count as a journey script: an area with only screens is still listed", () => {
    const r: Result[] = [
      { id: "continuity/settings-general-light", area: "settings", status: "ok", shots: [] },
      { id: "agent/read", area: "agent", status: "ok", shots: [] },
    ];
    expect(noScriptAreas(["settings", "agent", "sync"], r)).toEqual(["settings", "sync"]);
  });

  it("an unrecorded continuity failure gets its screen's area", () => {
    const out = fillMissing([], { testResults: [{ status: "failed", assertionResults: [{ title: "continuity/settings-about-dark", status: "failed" }, { title: "continuity/access-card-light", status: "failed" }, { title: "continuity/stable-capture", status: "failed" }] }] });
    expect(out.map((r) => r.area)).toEqual(["settings", "agent", "continuity"]);
  });
});
