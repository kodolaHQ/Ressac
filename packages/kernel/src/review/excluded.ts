/**
 * Heavy tool folders an agent-writable folder's review leaves out, by fixed name (Ressac's choice, not the agent's):
 * installs, build caches, virtual envs. Nothing that runs may live under one (a site app's tweak, say), or the user
 * would never see its code. Kept apart from repo.ts so the site schemas (chrome too) can read it.
 */
export const AGENT_EXCLUDED_NAMES: readonly string[] = ["node_modules", "target", ".venv", "__pycache__", ".next"];
