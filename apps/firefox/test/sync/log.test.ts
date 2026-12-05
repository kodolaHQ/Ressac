import { mkdir, mkdtemp, readdir, readFile, copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, expect, it } from "vitest";
import { newVaultKey } from "../../host/sync/crypto.ts";
import { readNewChunks, writeChunk } from "../../host/sync/log.ts";
import type { SyncRecord } from "../../shared/sync.ts";

const rec = (id: string, data: unknown = "x"): SyncRecord => ({ kind: "k", id, v: { c: 1, d: "devA" }, data });
const chunk = (dir: string, dev: string, seq: number) => join(dir, "devices", dev, `${String(seq).padStart(8, "0")}.chunk`);
const ids = (r: { records: SyncRecord[] }) => r.records.map((x) => x.id);
let dir: string;
const key = newVaultKey();
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "ressac-log-")); });

it("reads another device's chunk once, then nothing", async () => {
  await writeChunk(dir, "v", "devA", 1, key, [rec("a")]);
  const r = await readNewChunks(dir, "v", key, {}, "devB");
  expect(ids(r)).toEqual(["a"]);
  expect(r.cursors.devA).toBe(1);
  expect(ids(await readNewChunks(dir, "v", key, r.cursors, "devB"))).toEqual([]);
});
it("stops at a missing chunk and resumes when it appears", async () => {
  await writeChunk(dir, "v", "devA", 1, key, [rec("a1")]);
  await writeChunk(dir, "v", "devA", 3, key, [rec("a3")]);
  const r = await readNewChunks(dir, "v", key, {}, "devB");
  expect(ids(r)).toEqual(["a1"]);
  expect(r.cursors.devA).toBe(1);
  await writeChunk(dir, "v", "devA", 2, key, [rec("a2")]);
  const r2 = await readNewChunks(dir, "v", key, r.cursors, "devB");
  expect(ids(r2)).toEqual(["a2", "a3"]);
  expect(r2.cursors.devA).toBe(3);
});
it("stops at a truncated chunk and reads it once restored", async () => {
  await writeChunk(dir, "v", "devA", 1, key, [rec("a1")]);
  await writeChunk(dir, "v", "devA", 2, key, [rec("a2")]);
  const p = chunk(dir, "devA", 2), whole = await readFile(p);
  await writeFile(p, whole.subarray(0, whole.length / 2));
  const r = await readNewChunks(dir, "v", key, {}, "devB");
  expect(ids(r)).toEqual(["a1"]);
  expect(r.cursors.devA).toBe(1);
  await writeFile(p, whole);
  expect(ids(await readNewChunks(dir, "v", key, r.cursors, "devB"))).toEqual(["a2"]);
});
it("refuses a chunk copied into another device's folder", async () => {
  await writeChunk(dir, "v", "devA", 1, key, [rec("a")]);
  await mkdir(join(dir, "devices", "devC"), { recursive: true });
  await copyFile(chunk(dir, "devA", 1), chunk(dir, "devC", 1));
  const r = await readNewChunks(dir, "v", key, { devA: 1 }, "devB");
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devC ?? 0).toBe(0);
});
it("never writes plaintext, never reads self, ignores stray files", async () => {
  await writeChunk(dir, "v", "devA", 1, key, [rec("a", "secret-plaintext-xyz")]);
  await writeChunk(dir, "v", "devB", 1, key, [rec("mine")]);
  for (const d of await readdir(join(dir, "devices"), { recursive: true }))
    if (d.endsWith(".chunk")) expect((await readFile(join(dir, "devices", d))).includes("secret-plaintext-xyz")).toBe(false);
  await writeFile(join(dir, "devices", "devA", ".00000002.chunk.tmp"), "junk");
  await writeFile(join(dir, "devices", "devA", "notes.txt"), "junk");
  await mkdir(join(dir, "devices", ".hidden"), { recursive: true });
  const r = await readNewChunks(dir, "v", key, {}, "devB");
  expect(ids(r)).toEqual(["a"]);
  expect(r.cursors.devB).toBeUndefined();
});
it("counts a chunk whose JSON is not { records } as not opening", async () => {
  const { seal } = await import("../../host/sync/crypto.ts");
  await mkdir(join(dir, "devices", "devA"), { recursive: true });
  await writeFile(chunk(dir, "devA", 1), seal(key, Buffer.from('{"nope":1}'), "v/devA/1"));
  const r = await readNewChunks(dir, "v", key, {}, "devB");
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devA ?? 0).toBe(0);
});
