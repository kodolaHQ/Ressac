import { afterAll } from "vitest";
import { launchRessac, type LaunchedRessac } from "../../e2e/launch.ts";
import { waitFor } from "../../e2e/firefox.ts";
import { click, inUi, waitUi } from "../../e2e/ui.ts";
import { spawnSync } from "node:child_process";
import { CONTAINER, limaEnv, limactl, VM_HOME } from "../machine.ts";
import { HOOK_SKIP, packaged } from "../packaged.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/workshop/workshop-two-copies.md: two copies of Ressac for one user share one machine. The first runs the
// agent; the second is refused with « Un autre Ressac ouvert… » and leaves the machine alone (it used to pause or restart
// it, in a loop: the agent never opened and the fans spun). The second is launched by hand, not by openSession: its
// machine preparation would wipe the running machine the first one uses.
let a: Session | undefined;
let b: LaunchedRessac | undefined;
afterAll(async () => {
  await b?.close();
  await a?.close();
});

const OTHER = /Un autre Ressac ouvert sur cet ordinateur/;

journey("workshop/workshop-two-copies", "workshop", { timeout: 30 * 60_000, tier: "release" }, async (ctx) => {
  // The second copy is the dev build with its machine hooks (RESSAC_VM_HOME…), which a packaged app ignores.
  if (packaged()) return HOOK_SKIP;
  a = await openSession();
  ctx.session = a;
  if (!(await a.ask("Réponds en une seule ligne qui commence par SALUT:", "SALUT"))) throw new Error("le premier Ressac n'a pas eu de réponse");

  b = await launchRessac({
    width: 1440,
    height: 900,
    realTools: true,
    env: { RESSAC_VM_HOME: VM_HOME, RESSAC_CONTAINER: CONTAINER, RESSAC_CONTAINER_PORTS: "5400-5419", RESSAC_PORT_MCP_EXTERNAL: "0", RESSAC_SENTRY_DSN: "", RESSAC_TEST_CLI_PRESENT: "", RESSAC_TEST_REAL_MACHINE: "1" },
  });
  const m = b.marionette;
  await m.setContext("chrome");
  await waitFor(m, "return !!window.ressacWindow", (v) => v === true, 60_000);
  await waitUi(m, "return !!doc.querySelector('[data-testid=\"agent-button\"]')");
  await click(m, '[data-testid="agent-button"]');
  // The panel asks the machine (wake) as it opens: the refusal is that wake's error, shown in the panel.
  await waitUi(m, `return ${OTHER}.test(doc.body.innerText)`, [], 3 * 60_000, "agent").catch(async () => {
    throw new Error(`le second Ressac ne dit pas qu'un autre Ressac utilise la machine ; son panneau : ${await inUi<string>(m, "return doc.body.innerText.replace(/\\s+/g, ' ').slice(0, 300)", [], "agent")}`);
  });

  // The first one still has its machine: it answers again.
  if (!(await a.ask("Réponds en une seule ligne qui commence par ENCORE:", "ENCORE"))) throw new Error("le premier Ressac n'a plus de réponse après l'ouverture du second");

  // The second one quits: its quit script must not stop the first one's machine. The window starts at its quit and
  // outlasts its grace (3 s) plus the start of a stop (the status leaves Running at once).
  await b.close();
  b = undefined;
  await new Promise((r) => setTimeout(r, 10_000));
  // Checked before asking: an ask would wake a stopped machine again and hide the stop.
  const state = spawnSync(limactl(), ["list", "--format", "{{.Status}}", "ressac"], { env: { ...process.env, ...limaEnv() }, encoding: "utf8" }).stdout.trim();
  if (state !== "Running") throw new Error(`la fermeture du second Ressac a arrêté la machine du premier (état : ${state || "inconnu"})`);
  if (!(await a.ask("Réponds en une seule ligne qui commence par ENFIN:", "ENFIN"))) throw new Error("le premier Ressac n'a plus de réponse après la fermeture du second");
});
