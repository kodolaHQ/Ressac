import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { newVaultKey } from "../../host/sync/crypto.ts";
import { newSigner } from "../../host/sync/wrap.ts";

// Every open of a chunk file, to see what readChunk reads.
const opened = vi.hoisted(() => [] as string[]);
vi.mock("node:fs/promises", async (orig) => {
  const m = await orig<typeof import("node:fs/promises")>();
  return { ...m, open: (p: string, ...rest: unknown[]) => (opened.push(String(p)), (m.open as (...a: unknown[]) => unknown)(p, ...rest)) };
});
const { readChunk, readNewChunks, writeChunk } = await import("../../host/sync/log.ts");

it("a folder no member may sign for is never read: a 256 MiB chunk there costs no memory at each poll", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ressac-sync-unsigned-"));
  const g = { dir, vaultId: "v", id: "1-x", key: newVaultKey() };
  const s = newSigner();
  await writeChunk(g, "fake", 1, s.priv, [{ kind: "setting", id: "a", v: { c: 1, d: "fake" }, data: 1 }]);
  opened.length = 0;
  expect(await readChunk(g, "fake", 1, () => [])).toBe(null);
  expect((await readNewChunks(g, {}, "self", () => [])).cursors.fake).toBeUndefined();
  expect(opened.filter((p) => p.endsWith(".chunk"))).toEqual([]);
});
