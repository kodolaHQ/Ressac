import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll } from "vitest";
import { inUi } from "../../e2e/ui.ts";
import { journey } from "../results.ts";
import { CONTAINER, machineShell, openSession, VM_HOME, type Session } from "../session.ts";

// Card journeys/workshop/workshop-unclean-shutdown.md: the storage damage of the cut seen in 0.1.41 (the container's layer
// loses its `link` and `lower` files), then Ressac and its machine killed at once (SIGKILL, by the pid this run launched
// and the processes naming this run's machine home, never by name). On relaunch the kernel finds the container's storage
// unreadable (« getting graph driver info »), removes it and recreates it (packages/kernel/src/container/workshop.ts
// state()): the user sees no error, only a longer start, and the agent answers without signing in again.
let s: Session | undefined;
afterAll(async () => s?.close());

const containerId = () => machineShell(`podman container inspect ${CONTAINER} -f '{{.Id}}'`);

journey("workshop/workshop-unclean-shutdown", "workshop", { timeout: 40 * 60_000 }, async (ctx) => {
  s = await openSession();
  ctx.session = s;
  if (!(await s.ask("Réponds en une seule ligne qui commence par PRET:", "PRET"))) throw new Error("pas de première réponse avant l'arrêt");
  // A file of the agent's workspace, which must outlive the repair.
  const marker = `quality-${Date.now()}.txt`;
  fs.writeFileSync(path.join(s.w.dataDir, "workspace", marker), "avant l'arrêt");
  const before = containerId();
  const layer = /\/overlay\/([^/]+)\/diff$/.exec(machineShell(`podman container inspect ${CONTAINER} -f '{{.GraphDriver.Data.UpperDir}}'`))?.[1];
  if (!layer) throw new Error("couche du conteneur introuvable");
  const dir = `/var/lib/containers/storage/overlay/${layer}`;
  // Written to the disk before the cut, or the kill would drop the damage.
  machineShell(`truncate -s 0 ${dir}/link ${dir}/lower && sync`);
  // The Mac's cut: the machine's processes (they name this run's home), and Ressac's group.
  spawnSync("pkill", ["-9", "-f", VM_HOME]);
  await s.relaunchAfterKill();

  // The panel never shows the storage error while the agent comes back: the first sighting fails the journey at once.
  let done = false;
  const watch = (async () => {
    while (!done) {
      const t = await inUi<string>(s!.m, "return doc.body?.innerText ?? ''", [], "agent").catch(() => "");
      const line = /.*(workshop inspect|graph driver info).*/i.exec(t)?.[0];
      if (line) {
        // What the repair reads and runs (workshop.ts state() then rm -f): their answers say why the container was not recreated.
        const tryIt = (command: string) => {
          try {
            return `réussit (${machineShell(command)})`;
          } catch (e) {
            return `échoue (${(e instanceof Error ? e.message : String(e)).slice(0, 200)})`;
          }
        };
        const probe = tryIt(`podman inspect -f '{{.State.Running}}' ${CONTAINER}`);
        throw new Error(`l'atelier ne s'est pas réparé, le panneau montre « ${line.trim()} » ; à la main, l'inspect de l'état ${probe}, podman rm -f ${tryIt(`podman rm -f ${CONTAINER}`)}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  })();
  const asked = s.ask("Bonjour. Réponds en une seule ligne qui commence par REVENU:", "REVENU");
  // The loser of the race must not end as an unhandled rejection.
  asked.catch(() => {});
  watch.catch(() => {});
  let answer: string | null;
  try {
    answer = await Promise.race([asked, watch.then(() => null)]);
  } finally {
    done = true;
  }
  if (!answer) throw new Error("aucune réponse après la relance");
  const after = containerId();
  if (after === before) throw new Error("le conteneur n'a pas été recréé (même identifiant qu'avant l'arrêt)");
  if (machineShell(`podman exec ${CONTAINER} cat /workspace/${marker}`) !== "avant l'arrêt") throw new Error("le fichier de l'espace de travail a disparu");
});
