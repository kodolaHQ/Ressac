import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { packaged } from "../packaged.ts";
import { record } from "../results.ts";
import { openSession, type Session } from "../session.ts";
import { referencesDir } from "./accept.ts";
import { compare } from "./compare.ts";
import { currentStamp, readMeta, stampReason } from "./stamp.ts";
import { capture, SCREENS } from "./screens.ts";

// Visual continuity: each screen of SCREENS, on the fixed test profile, light then dark, against its reference image
// (`<quality dir>/references/<platform>/<screen>-<theme>.png`, made by `quality:accept`). Every screen runs whatever the
// run's areas: a difference on an area the branch touches is « Changement à valider », elsewhere it is « Cassé ».

const RUN = process.env.RESSAC_QUALITY_RUN_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "ressac-quality-shots-"));
const OUT = path.join(RUN, "continuity");
const AREAS = (process.env.RESSAC_QUALITY_AREAS ?? "").split(",").filter(Boolean);
const REFS = referencesDir();
// The fixed profile needs the dev build's test hooks.
const DEV_ONLY = "continuité : build de dev seulement";
const rel = (f: string) => path.relative(RUN, f);

// One session per theme, opened by its first test and closed when the other theme starts: tests stay top-level, so the
// runner's retry (`-t ^<id>$`) finds them by id.
let current: { theme: string; s: Promise<Session> } | undefined;
async function session(theme: "light" | "dark"): Promise<Session> {
  if (current?.theme !== theme) {
    await (await current?.s.catch(() => undefined))?.close();
    current = { theme, s: openSession({ fixedData: true, theme }) };
  }
  return current.s;
}
afterAll(async () => (await current?.s.catch(() => undefined))?.close());

for (const theme of ["light", "dark"] as const) {
  // Review Focus 3: a capture is stable, or every comparison against a reference would be noise.
  if (theme === "light")
    it("continuity/stable-capture", async () => {
      if (packaged()) return record({ id: "continuity/stable-capture", area: "continuity", status: "unverified", reason: DEV_ONLY, shots: [] });
      const s = await session(theme);
      const home = SCREENS.find((x) => x.id === "home")!;
      await home.open(s);
      const a = await capture(s, path.join(RUN, "continuity-stable", "1.png"));
      await SCREENS.find((x) => x.id === "sidebar")!.open(s);
      await home.open(s);
      const b = await capture(s, path.join(RUN, "continuity-stable", "2.png"));
      const r = compare(a, b, home.masks ?? []);
      if (!r.same) fs.writeFileSync(path.join(RUN, "continuity-stable", "diff.png"), r.diff);
      expect(r).toMatchObject({ same: true });
      // Recorded on a pass too: a failure then a passing retry is « OK (instable) », not left « Cassé » (merge needs both runs' records).
      record({ id: "continuity/stable-capture", area: "continuity", status: "ok", shots: [] });
    });

  for (const screen of SCREENS.filter((x) => x.theme === theme)) {
    const id = `continuity/${screen.id}-${theme}`;
    it(id, async () => {
      if (packaged()) return record({ id, area: screen.area, status: "unverified", reason: DEV_ONLY, shots: [] });
      const s = await session(theme);
      const file = path.join(OUT, `${screen.id}-${theme}.png`);
      try {
        await screen.open(s);
      } catch (e) {
        await capture(s, file).catch(() => {});
        record({ id, area: screen.area, status: "broken", reason: `l'écran ne s'ouvre pas : ${e instanceof Error ? e.message : String(e)}`, shots: fs.existsSync(file) ? [rel(file)] : [] });
        throw e;
      }
      const shot = await capture(s, file);
      const ref = path.join(REFS, path.basename(file));
      if (!fs.existsSync(ref)) return record({ id, area: screen.area, status: "to-accept", reason: "pas encore de référence", shots: [rel(file)] });
      const r = compare(fs.readFileSync(ref), shot, screen.masks ?? []);
      if (r.same) return record({ id, area: screen.area, status: "ok", shots: [] });
      const diff = path.join(OUT, `${screen.id}-${theme}-diff.png`);
      fs.writeFileSync(diff, r.diff);
      // The recap's before/after: a copy beside the capture, so its relative links work.
      const before = path.join(OUT, `${screen.id}-${theme}-ref.png`);
      fs.copyFileSync(ref, before);
      const touched = AREAS.includes(screen.area);
      // References taken on another engine or system (or before stamps): a difference is expected, never « Cassé ».
      const meta = readMeta(REFS);
      const expected = stampReason(meta?.files?.[path.basename(file)], currentStamp());
      const accept = touched || expected !== undefined;
      record({
        id,
        area: screen.area,
        status: accept ? "to-accept" : "broken",
        reason: `${r.changedPixels} pixels changés${expected ? ` : ${expected}` : touched ? "" : ` sur une zone que la branche ne touche pas (${screen.area})`} ; référence : ${ref}`,
        shots: [rel(file), rel(diff), rel(before)],
        changed: r.changedPixels,
      });
      if (!accept) throw new Error(`${id}: ${r.changedPixels} pixels changed`);
    });
  }
}
