// `quality:login`: signs the quality machine's agent in once, by hand, where no Docker holds a login (Linux, Windows).
// A visible Ressac on a fresh quality machine: the owner signs Claude Code in and finishes its first run in the terminal
// view; its home volume then goes to agent-home.tar (machine.ts), which every later run's new machine imports.
// Run by vitest (vitest.quality-login.config.ts): the e2e helpers it drives import without extensions.
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { takeLock } from "./lock.ts";
import { agentHomeTar, claudeStatus, CONTAINER, podman, wipeMachine } from "./machine.ts";
import { qualityRoot } from "./paths.ts";
import { openSession } from "./session.ts";

const signedIn = () => {
  try {
    return (JSON.parse(claudeStatus()) as { loggedIn?: unknown }).loggedIn === true;
  } catch {
    return false;
  }
};
// Claude Code's first run in a terminal (theme…) writes this: without it the terminal journeys stop at its menu.
const onboarded = () => {
  try {
    return (JSON.parse(String(podman(["exec", CONTAINER, "cat", "/home/node/.claude.json"], { encoding: "utf8", timeout: 30_000 }).stdout)) as { hasCompletedOnboarding?: unknown }).hasCompletedOnboarding === true;
  } catch {
    return false;
  }
};

test("connexion Claude de la machine qualité", { timeout: 45 * 60_000 }, async () => {
  const root = qualityRoot();
  fs.mkdirSync(root, { recursive: true });
  const release = takeLock(path.join(root, "run.lock"));
  if (typeof release !== "function") throw new Error(`Une passe qualité tourne déjà (pid ${release}). Attends qu'elle finisse.`);
  try {
    wipeMachine();
    const s = await openSession({ headed: true, agentView: "chat" });
    try {
      console.log(`Dans la fenêtre Ressac qui s'ouvre :
  1. panneau de l'agent : « Se connecter », puis connectez-vous à Claude ;
  2. bouton >_ (vue terminal) : finissez le premier lancement de Claude Code (thème…) jusqu'à son invite ❯.
Attente jusqu'à 30 min ; la fenêtre se ferme seule ensuite.`);
      const end = Date.now() + 30 * 60_000;
      while (!(signedIn() && onboarded())) {
        if (Date.now() > end) throw new Error("pas connecté en 30 min");
        await new Promise((r) => setTimeout(r, 5000));
      }
    } finally {
      await s.close(); // exports the home volume while the machine runs (keepClaudeLogin)
    }
    expect(fs.existsSync(agentHomeTar()), `connecté, mais ${agentHomeTar()} n'a pas été écrit`).toBe(true);
    console.log(`Connexion gardée dans ${agentHomeTar()} : les prochaines passes démarrent connectées.`);
  } finally {
    wipeMachine();
    release();
  }
});
