import { filePath, platform, type Platform } from "../../shared/platform";

/** What to spawn for the agent host: the Node and host.mjs shipped in the app when present, else the dev build's constants (a packaged build carries no dev paths, so it throws). */
export async function hostCommand(
  resourcesDir: string,
  exists: (path: string) => Promise<boolean>,
  p: Platform = platform(),
): Promise<{ command: string; arguments: string[]; environment: Record<string, string> }> {
  const at = (path: string) => filePath(`${resourcesDir}/ressac-host/${path}`, p);
  const exe = p === "windows" ? ".exe" : "";
  if (await exists(at("host.mjs"))) {
    return { command: at(`node${exe}`), arguments: [at("host.mjs")], environment: { RESSAC_KERNEL_RESOURCES: at("kernel"), RESSAC_LLAMA_SERVER: at(`llama/llama-server${exe}`) } };
  }
  if (!__RESSAC_HOST__) throw new Error("the agent host is missing from this app");
  return { command: __RESSAC_NODE__, arguments: ["--import", __RESSAC_TSX__, __RESSAC_HOST__], environment: { RESSAC_LLAMA_SERVER: __RESSAC_LLAMA__ } };
}
