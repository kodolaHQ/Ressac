import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { e2eCards, recap, unscriptedCards } from "../../quality/recap.ts";
import { fillMissing, launchError, merge, runsTier, type Result } from "../../quality/results.ts";

describe("recap", () => {
  it("the recap leads with what the owner must do, then each status", () => {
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

describe("build line", () => {
  const opts = { branch: "b", areas: ["agent"], unmapped: [], platform: "mac" };
  it("names the packaged build's version and app, or the dev build", () => {
    expect(recap([], { ...opts, packaged: { version: "0.1.41", app: "/Users/ressacqa/Applications/Ressac.app" } })).toContain("Build packagé 0.1.41 (/Users/ressacqa/Applications/Ressac.app)");
    expect(recap([], opts)).toContain("Build de dev");
  });
});

describe("global change", () => {
  const screen = (n: number, changed: number): Result => ({ id: `continuity/s${n}-light`, area: "settings", status: "to-accept", shots: [`s${n}.png`], changed });
  const opts = { branch: "b", areas: ["settings"], unmapped: [], platform: "mac" };
  it("8 changed screens make one block with the ids and the 3 largest diffs", () => {
    const md = recap(Array.from({ length: 8 }, (_, i) => screen(i, (i + 1) * 100)), opts);
    expect(md).toContain("Changement global (8 captures)");
    for (let i = 0; i < 8; i++) expect(md).toContain(`continuity/s${i}-light`);
    for (const i of [7, 6, 5]) expect(md).toContain(`![](s${i}.png)`);
    expect(md).not.toContain(`![](s0.png)`);
  });
  it("a broken screen is never grouped: it stays a Cassé line", () => {
    const md = recap([...Array.from({ length: 8 }, (_, i) => screen(i, 100)), { id: "continuity/x-light", area: "home", status: "broken", shots: ["x.png"], changed: 900 }], opts);
    expect(md).toContain("Changement global (8 captures)");
    expect(md.split("## Cassé")[1]).toContain("continuity/x-light");
    expect(md).toContain("s7-light\n\nLes trois");
    expect(md.match(/^continuity\/s0-light, .*$/m)![0]).not.toContain("x-light");
  });
  it("7 changed screens keep one line each", () => {
    const md = recap(Array.from({ length: 7 }, (_, i) => screen(i, 100)), opts);
    expect(md).not.toContain("Changement global");
    expect(md).toContain("![](s0.png)");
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
    const out = fillMissing([{ id: "agent/b", area: "agent", status: "broken", reason: "r", shots: [] }], rep([{ title: "agent/a", status: "failed", failureMessages: ["Error: timeout\n at x"] }, { title: "agent/b", status: "failed" }, { title: "agent/c", status: "skipped" }]));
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
  it("lists the cards without a script per area, by id", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "q-cards-"));
    for (const [area, id, fm] of [["agent", "a-one", "script: agent/a.quality.ts"], ["agent", "a-two", "priority: true"], ["sync", "s-one", "accounts: []"]] as const) {
      fs.mkdirSync(path.join(dir, area), { recursive: true });
      fs.writeFileSync(path.join(dir, area, `${id}.md`), `---\nid: ${id}\n${fm}\n---\n\n# T\n`);
    }
    const noScript = unscriptedCards(["agent", "sync", "empty"], dir);
    expect(noScript).toEqual({ agent: ["a-two"], sync: ["s-one"] });
    expect(recap([], { branch: "b", areas: ["agent"], unmapped: [], platform: "mac", noScript })).toContain("- agent : a-two");
  });

  it("a card covered by e2e is listed once under « Couvert par e2e », never under « pas encore de script »", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "q-cards-"));
    fs.mkdirSync(path.join(dir, "settings"));
    fs.writeFileSync(path.join(dir, "settings", "about.md"), "---\nid: about\ne2e: e2e/settings.e2e.ts\n---\n\n# T\n");
    fs.writeFileSync(path.join(dir, "settings", "tour.md"), "---\nid: tour\n---\n\n# T\n");
    const noScript = unscriptedCards(["settings"], dir);
    const e2e = e2eCards(["settings"], dir);
    expect(noScript).toEqual({ settings: ["tour"] });
    const md = recap([], { branch: "b", areas: ["settings"], unmapped: [], platform: "mac", noScript, e2e });
    expect(md).toContain("## Couvert par e2e (non lancé par cette passe : voir le résumé de l'agent)\n\n- settings : about (e2e/settings.e2e.ts)");
    expect(md.split("about").length - 1).toBe(1);
  });

  it("a run with nothing run says so, and a change to accept shows before and after", () => {
    expect(recap([], { branch: "b", areas: [], unmapped: [], platform: "mac" })).toContain("Aucune zone lancée : rien n'a été vérifié");
    // The release's continuity-only pass replays no area but checks the screens.
    expect(recap([{ id: "continuity/home-light", area: "home", status: "ok", shots: [] }], { branch: "b", areas: [], unmapped: [], platform: "mac" })).not.toContain("Aucune zone lancée");
    const md = recap([{ id: "continuity/home-light", area: "home", status: "to-accept", shots: ["c/home-light.png", "c/home-light-diff.png", "c/home-light-ref.png"] }], { branch: "b", areas: ["home"], unmapped: [], platform: "mac" });
    expect(md).toContain("Avant : ![](c/home-light-ref.png) Après : ![](c/home-light.png) Écart : ![](c/home-light-diff.png)");
  });

  it("a test vitest reports failed overrides a later ok record", () => {
    const ok: Result = { id: "agent/slow", area: "agent", status: "ok", shots: [] };
    const out = fillMissing([ok], { testResults: [{ status: "failed", assertionResults: [{ title: "agent/slow", status: "failed", failureMessages: ["Error: timeout"] }] }] });
    expect(out).toHaveLength(1);
    expect(out[0]!.status).toBe("broken");
  });

  it("an unrecorded continuity failure gets its screen's area", () => {
    const out = fillMissing([], { testResults: [{ status: "failed", assertionResults: [{ title: "continuity/settings-about-dark", status: "failed" }, { title: "continuity/access-card-light", status: "failed" }, { title: "continuity/stable-capture", status: "failed" }] }] });
    expect(out.map((r) => r.area)).toEqual(["settings", "agent", "continuity"]);
  });
});

describe("tiers", () => {
  it("a release journey runs only when the release tier is asked (or no tier is set)", () => {
    expect(runsTier("release", "merge")).toBe(false);
    expect(runsTier("release", "merge,release")).toBe(true);
    expect(runsTier("release", undefined)).toBe(true);
    expect(runsTier(undefined, "merge")).toBe(true);
  });
  it("the recap shows a release skip under « Pas vérifié »", () => {
    const md = recap([{ id: "workshop/fresh", area: "workshop", status: "unverified", reason: "passage de release", shots: [] }], { branch: "b", areas: ["workshop"], unmapped: [], platform: "mac" });
    expect(md).toContain("## Pas vérifié\n\n- workshop/fresh : passage de release");
  });
});
