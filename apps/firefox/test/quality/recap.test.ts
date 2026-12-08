import { describe, expect, it } from "vitest";
import { recap } from "../../quality/recap.ts";
import { merge, type Result } from "../../quality/results.ts";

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
