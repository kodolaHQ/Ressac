import { readdirSync } from "node:fs";
import { join } from "node:path";
import { callMcpTool } from "../test/mcp";
import type { Marionette } from "./marionette";
import { click, waitUi } from "./ui";

/** Calls a tool of the kernel's MCP server of a launched Ressac (config at `<dataDir>/workspace/.ressac/mcp.json`). */
export const callTool = (dataDir: string, name: string, args: Record<string, unknown> = {}) => callMcpTool(join(dataDir, "workspace"), name, args);
/**
 * Calls a tool as the panel's agent session (its own token, `.ressac/sessions/<session>.json`): the main token has no
 * discussion, so its read card never offers « Toujours pour cet onglet ». Waits until exactly one session config is
 * there (the folder may not exist yet): with several, which is the panel's is unknown, so it fails rather than guess.
 */
export async function callSessionTool(dataDir: string, name: string, args: Record<string, unknown> = {}) {
  const folder = join(dataDir, "workspace", ".ressac", "sessions");
  const configs = () => {
    try {
      return readdirSync(folder).filter((f) => f.endsWith(".json"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };
  const deadline = Date.now() + 20_000;
  let found = configs();
  while (found.length !== 1) {
    if (Date.now() > deadline) throw new Error(`expected one agent session config, found ${found.length}`);
    await new Promise((r) => setTimeout(r, 100));
    found = configs();
  }
  return callMcpTool(join(dataDir, "workspace"), name, args, join(folder, found[0]!));
}

const HISTORY_CARD = '[data-testid="widget-data-request"]';
/** The history card, put up by a first history read and answered with `button` (once per conversation); resolves with that read. */
export async function answerHistory(m: Marionette, dataDir: string, button: "Refuser" | "Autoriser pour cette conversation" = "Autoriser pour cette conversation") {
  const first = callTool(dataDir, "search_history", { query: "x" });
  await waitUi(m, `return !!doc.querySelector(${JSON.stringify(`${HISTORY_CARD} [data-testid="history-request"]`)})`, [], 15_000);
  await click(m, `${HISTORY_CARD} button`, { text: button });
  return first;
}
