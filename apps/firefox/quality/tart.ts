// Tart clones of the `ressac-test` VM for the update journey, and the plain-http feed they read from the Mac.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export const CLONE_PREFIX = "ressac-quality-";
// The Mac's side of Tart's bridge (it exists only while a VM runs).
export const BRIDGE_HOST = "192.168.64.1";

/** The clones a killed run left behind, from `tart list` output: only names with our prefix, never `ressac-test` or an image. */
export function stale(list: string): string[] {
  return list
    .split("\n")
    .map((l) => l.trim().split(/\s+/))
    .filter(([source, name]) => source === "local" && name?.startsWith(CLONE_PREFIX))
    .map(([, name]) => name!);
}

/** Serves the files of `dir` by base name (any query ignored, nothing outside `dir`), on the bridge by default. */
export function serveFeed(dir: string, port: number, host = BRIDGE_HOST): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    let name = "";
    try {
      name = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname.slice(1));
    } catch {
      // a malformed escape: served as missing below
    }
    const file = path.join(dir, name);
    if (name !== path.basename(name) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Length": fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () =>
      resolve({
        url: `http://${host}:${(server.address() as AddressInfo).port}`,
        close: () => new Promise<void>((r) => server.close(() => r()).closeAllConnections()),
      }),
    );
  });
}
