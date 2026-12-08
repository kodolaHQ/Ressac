import { mkdir, mkdtemp, readdir, readFile, copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, expect, it } from "vitest";
import { newVaultKey } from "../../host/sync/crypto.ts";
import { CHUNK_MAX, type Gen, readCapped, readChunk, readNewChunks, SMALL_MAX, writeChunk } from "../../host/sync/log.ts";
import { execFileSync } from "node:child_process";
import { truncate } from "node:fs/promises";
import { newSigner, signBytes } from "../../host/sync/wrap.ts";
import type { SyncRecord } from "../../shared/sync.ts";

const rec = (id: string, data: unknown = "x"): SyncRecord => ({ kind: "k", id, v: { c: 1, d: "devA" }, data });
const chunk = (dir: string, dev: string, seq: number) => join(dir, "devices", dev, `${String(seq).padStart(8, "0")}.chunk`);
const ids = (r: { chunks: { records: SyncRecord[] }[] }) => r.chunks.flatMap((c) => c.records.map((x) => x.id));
let dir: string;
const key = newVaultKey();
const signer = newSigner();
let g: Gen;
/** Every chunk here is signed by `signer`. */
const by = () => [signer.pub];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ressac-log-"));
  g = { dir, vaultId: "v", id: "1-devA", key };
});

it("reads another device's chunk once, then nothing", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a")]);
  const r = await readNewChunks(g, {}, "devB", by);
  expect(ids(r)).toEqual(["a"]);
  expect(r.cursors.devA).toBe(1);
  expect(ids(await readNewChunks(g, r.cursors, "devB", by))).toEqual([]);
});
it("stops at a missing chunk and resumes when it appears", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a1")]);
  await writeChunk(g, "devA", 3, signer.priv, [rec("a3")]);
  const r = await readNewChunks(g, {}, "devB", by);
  expect(ids(r)).toEqual(["a1"]);
  expect(r.cursors.devA).toBe(1);
  await writeChunk(g, "devA", 2, signer.priv, [rec("a2")]);
  const r2 = await readNewChunks(g, r.cursors, "devB", by);
  expect(ids(r2)).toEqual(["a2", "a3"]);
  expect(r2.cursors.devA).toBe(3);
});
it("stops at a truncated chunk and reads it once restored", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a1")]);
  await writeChunk(g, "devA", 2, signer.priv, [rec("a2")]);
  const p = chunk(dir, "devA", 2), whole = await readFile(p);
  await writeFile(p, whole.subarray(0, whole.length / 2));
  const r = await readNewChunks(g, {}, "devB", by);
  expect(ids(r)).toEqual(["a1"]);
  expect(r.cursors.devA).toBe(1);
  await writeFile(p, whole);
  expect(ids(await readNewChunks(g, r.cursors, "devB", by))).toEqual(["a2"]);
});
it("refuses a chunk copied into another device's folder", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a")]);
  await mkdir(join(dir, "devices", "devC"), { recursive: true });
  await copyFile(chunk(dir, "devA", 1), chunk(dir, "devC", 1));
  const r = await readNewChunks(g, { devA: 1 }, "devB", by);
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devC ?? 0).toBe(0);
});
it("never writes plaintext, never reads self, ignores stray files", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a", "secret-plaintext-xyz")]);
  await writeChunk(g, "devB", 1, signer.priv, [rec("mine")]);
  for (const d of await readdir(join(dir, "devices"), { recursive: true }))
    if (d.endsWith(".chunk")) expect((await readFile(join(dir, "devices", d))).includes("secret-plaintext-xyz")).toBe(false);
  await writeFile(join(dir, "devices", "devA", ".00000002.chunk.tmp"), "junk");
  await writeFile(join(dir, "devices", "devA", "notes.txt"), "junk");
  await mkdir(join(dir, "devices", ".hidden"), { recursive: true });
  const r = await readNewChunks(g, {}, "devB", by);
  expect(ids(r)).toEqual(["a"]);
  expect(r.cursors.devB).toBeUndefined();
});
it("counts a chunk whose JSON is not { records } as not opening", async () => {
  const { seal } = await import("../../host/sync/crypto.ts");
  const body = seal(key, Buffer.from('{"nope":1}'), "v/1-devA/devA/1");
  await mkdir(join(dir, "devices", "devA"), { recursive: true });
  await writeFile(chunk(dir, "devA", 1), Buffer.concat([body, signBytes(signer.priv, Buffer.concat([Buffer.from("v/1-devA/devA/1"), body]))]));
  const r = await readNewChunks(g, {}, "devB", by);
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devA ?? 0).toBe(0);
});


it("a chunk opens only in the generation it was written in, with that generation's key", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a")]);
  expect((await readChunk(g, "devA", 1, by))?.map((r) => r.id)).toEqual(["a"]);
  expect(await readChunk({ ...g, key: newVaultKey() }, "devA", 1, by)).toBeNull();
  // The same bytes under another generation's name: the aad binds the generation.
  expect(await readChunk({ ...g, id: "2-devA" }, "devA", 1, by)).toBeNull();
});
it("a chunk too short to hold a signature does not open", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a")]);
  await writeFile(chunk(dir, "devA", 1), Buffer.from([0, 0, 1]));
  expect(await readChunk(g, "devA", 1, by)).toBeNull();
});
it("a chunk not signed by one of the given keys does not open, and stops that device", async () => {
  await writeChunk(g, "devA", 1, newSigner().priv, [rec("a")]);
  expect(await readChunk(g, "devA", 1, by)).toBeNull();
  const r = await readNewChunks(g, {}, "devB", by);
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devA ?? 0).toBe(0);
});
it("a chunk whose signer is known is checked before its key is used", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a")]);
  let looked = 0;
  const counting = { ...g, get key() { looked++; return key; } };
  expect(await readChunk(counting, "devA", 1, () => [newSigner().pub])).toBeNull();
  expect(looked).toBe(0);
});
it("a chunk whose signer is inside (a joining device's first) is opened, then checked against the key its records name", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a")]);
  expect(await readChunk(g, "devA", 1, (records) => (records ? [signer.pub] : null))).not.toBeNull();
  expect(await readChunk(g, "devA", 1, (records) => (records ? [newSigner().pub] : null))).toBeNull();
});

it("a planted chunk bigger than any real one stops that device at it, without being read", async () => {
  await writeChunk(g, "devA", 1, signer.priv, [rec("a1")]);
  await writeChunk(g, "devA", 2, signer.priv, [rec("a2")]);
  await truncate(chunk(dir, "devA", 2), CHUNK_MAX + 1); // sparse: no real disk or memory used
  await expect(readCapped(chunk(dir, "devA", 2), CHUNK_MAX)).rejects.toThrow("refused");
  const r = await readNewChunks(g, {}, "devB", by);
  expect(ids(r)).toEqual(["a1"]);
  expect(r.cursors.devA).toBe(1);
});
it.skipIf(process.platform === "win32")("a named pipe in the folder is refused at once, never waited on", async () => {
  await mkdir(join(dir, "devices", "devA"), { recursive: true });
  execFileSync("mkfifo", [chunk(dir, "devA", 1)]);
  expect(await readChunk(g, "devA", 1, by)).toBe(null);
  await expect(readCapped(chunk(dir, "devA", 1), SMALL_MAX)).rejects.toThrow("not a file");
});
it("a small file over its cap is refused; a missing one throws ENOENT as before", async () => {
  const f = join(dir, "k.key");
  await writeFile(f, Buffer.alloc(SMALL_MAX + 1));
  await expect(readCapped(f, SMALL_MAX)).rejects.toThrow("refused");
  await expect(readCapped(join(dir, "none.key"), SMALL_MAX)).rejects.toMatchObject({ code: "ENOENT" });
});
it("a file that grows while it is read is refused, never read past its size", async () => {
  const f = join(dir, "g.key");
  await writeFile(f, "x".repeat(10));
  const { open } = await import("node:fs/promises");
  const h = await open(f, "r");
  const proto = Object.getPrototypeOf(h) as { stat: () => Promise<unknown> };
  await h.close();
  const stat = proto.stat;
  proto.stat = async function (this: { stat: () => Promise<unknown> }) {
    const st = await stat.call(this);
    await writeFile(f, "x".repeat(1_000_010)); // grows after stat, before the read
    return st;
  };
  try {
    await expect(readCapped(f, SMALL_MAX * 2)).rejects.toThrow("grew");
  } finally {
    proto.stat = stat;
  }
});
