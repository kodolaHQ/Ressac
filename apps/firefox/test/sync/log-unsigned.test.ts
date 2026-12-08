import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { newVaultKey } from "../../host/sync/crypto.ts";
import { newSigner } from "../../host/sync/wrap.ts";

// Every open of a chunk file, to see what readChunk reads.
const opened = vi.hoisted(() => [] as string[]);
// Paths whose next open fails once with EIO (a cloud file not downloaded yet, offline).
const failOnce = vi.hoisted(() => new Set<string>());
vi.mock("node:fs/promises", async (orig) => {
  const m = await orig<typeof import("node:fs/promises")>();
  const open = (p: string, ...rest: unknown[]) => {
    opened.push(String(p));
    if (failOnce.delete(String(p))) return Promise.reject(Object.assign(new Error("EIO: i/o error"), { code: "EIO" }));
    return (m.open as (...a: unknown[]) => unknown)(p, ...rest);
  };
  return { ...m, open };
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

it("a refused chunk is read once, then again only when its file or what its signer depends on changes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ressac-sync-refused-"));
  const g = { dir, vaultId: "v", id: "1-x", key: newVaultKey() };
  const real = newSigner(), other = newSigner();
  await writeChunk(g, "dev", 1, other.priv, [{ kind: "setting", id: "a", v: { c: 1, d: "dev" }, data: 1 }]);
  const refused = new Map<string, string>();
  const reads = () => opened.filter((p) => p.endsWith("00000001.chunk")).length;
  let ctx = "before";
  const pass = () => readNewChunks(g, {}, "self", () => null, { refused, context: () => ctx });
  opened.length = 0;
  expect((await pass()).cursors.dev).toBeUndefined();
  expect((await pass()).cursors.dev).toBeUndefined();
  expect(reads()).toBe(1);
  // What decides the signer changed (a vouch, an approval, new recovery words): read again.
  ctx = "after";
  await pass();
  expect(reads()).toBe(2);
  // The file itself changed (it finished syncing): read again, and taken.
  await writeChunk(g, "dev", 1, real.priv, [{ kind: "setting", id: "a", v: { c: 1, d: "dev" }, data: 1 }]);
  const got = await readNewChunks(g, {}, "self", () => [real.pub], { refused, context: () => ctx });
  expect(got.cursors.dev).toBe(1);
});

it("a chunk that failed to read (I/O error, not downloaded yet) is not remembered as refused: the next pass takes it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ressac-sync-eio-"));
  const g = { dir, vaultId: "v", id: "1-x", key: newVaultKey() };
  const s = newSigner();
  await writeChunk(g, "dev", 1, s.priv, [{ kind: "setting", id: "a", v: { c: 1, d: "dev" }, data: 1 }]);
  const memo = { refused: new Map<string, string>(), context: () => "" };
  failOnce.add(join(dir, "devices", "dev", "00000001.chunk"));
  expect((await readNewChunks(g, {}, "self", () => [s.pub], memo)).cursors.dev).toBeUndefined();
  expect((await readNewChunks(g, {}, "self", () => [s.pub], memo)).cursors.dev).toBe(1);
});
