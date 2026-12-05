import { mkdir, mkdtemp, readdir, readFile, copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, expect, it } from "vitest";
import { newVaultKey } from "../../host/sync/crypto.ts";
import { readChunk, readNewChunks, writeChunk, type Keyring } from "../../host/sync/log.ts";
import { newSigner } from "../../host/sync/wrap.ts";
import type { SyncRecord } from "../../shared/sync.ts";

const rec = (id: string, data: unknown = "x"): SyncRecord => ({ kind: "k", id, v: { c: 1, d: "devA" }, data });
const chunk = (dir: string, dev: string, seq: number) => join(dir, "devices", dev, `${String(seq).padStart(8, "0")}.chunk`);
const ids = (r: { records: SyncRecord[] }) => r.records.map((x) => x.id);
let dir: string;
const key = newVaultKey();
const signer = newSigner();
const ring: Keyring = { vaultId: "v", keys: { 1: [key] }, sign: signer.priv };
/** Every chunk here is signed by `signer`. */
const by = () => [signer.pub];
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "ressac-log-")); });

it("reads another device's chunk once, then nothing", async () => {
  await writeChunk(dir, "v", "devA", 1, ring, [rec("a")]);
  const r = await readNewChunks(dir, "v", ring, {}, "devB", by);
  expect(ids(r)).toEqual(["a"]);
  expect(r.cursors.devA).toBe(1);
  expect(ids(await readNewChunks(dir, "v", ring, r.cursors, "devB", by))).toEqual([]);
});
it("stops at a missing chunk and resumes when it appears", async () => {
  await writeChunk(dir, "v", "devA", 1, ring, [rec("a1")]);
  await writeChunk(dir, "v", "devA", 3, ring, [rec("a3")]);
  const r = await readNewChunks(dir, "v", ring, {}, "devB", by);
  expect(ids(r)).toEqual(["a1"]);
  expect(r.cursors.devA).toBe(1);
  await writeChunk(dir, "v", "devA", 2, ring, [rec("a2")]);
  const r2 = await readNewChunks(dir, "v", ring, r.cursors, "devB", by);
  expect(ids(r2)).toEqual(["a2", "a3"]);
  expect(r2.cursors.devA).toBe(3);
});
it("stops at a truncated chunk and reads it once restored", async () => {
  await writeChunk(dir, "v", "devA", 1, ring, [rec("a1")]);
  await writeChunk(dir, "v", "devA", 2, ring, [rec("a2")]);
  const p = chunk(dir, "devA", 2), whole = await readFile(p);
  await writeFile(p, whole.subarray(0, whole.length / 2));
  const r = await readNewChunks(dir, "v", ring, {}, "devB", by);
  expect(ids(r)).toEqual(["a1"]);
  expect(r.cursors.devA).toBe(1);
  await writeFile(p, whole);
  expect(ids(await readNewChunks(dir, "v", ring, r.cursors, "devB", by))).toEqual(["a2"]);
});
it("refuses a chunk copied into another device's folder", async () => {
  await writeChunk(dir, "v", "devA", 1, ring, [rec("a")]);
  await mkdir(join(dir, "devices", "devC"), { recursive: true });
  await copyFile(chunk(dir, "devA", 1), chunk(dir, "devC", 1));
  const r = await readNewChunks(dir, "v", ring, { devA: 1 }, "devB", by);
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devC ?? 0).toBe(0);
});
it("never writes plaintext, never reads self, ignores stray files", async () => {
  await writeChunk(dir, "v", "devA", 1, ring, [rec("a", "secret-plaintext-xyz")]);
  await writeChunk(dir, "v", "devB", 1, ring, [rec("mine")]);
  for (const d of await readdir(join(dir, "devices"), { recursive: true }))
    if (d.endsWith(".chunk")) expect((await readFile(join(dir, "devices", d))).includes("secret-plaintext-xyz")).toBe(false);
  await writeFile(join(dir, "devices", "devA", ".00000002.chunk.tmp"), "junk");
  await writeFile(join(dir, "devices", "devA", "notes.txt"), "junk");
  await mkdir(join(dir, "devices", ".hidden"), { recursive: true });
  const r = await readNewChunks(dir, "v", ring, {}, "devB", by);
  expect(ids(r)).toEqual(["a"]);
  expect(r.cursors.devB).toBeUndefined();
});
it("counts a chunk whose JSON is not { records } as not opening", async () => {
  const { seal } = await import("../../host/sync/crypto.ts");
  await mkdir(join(dir, "devices", "devA"), { recursive: true });
  await writeFile(chunk(dir, "devA", 1), Buffer.concat([Buffer.from([0, 0, 0, 1]), seal(key, Buffer.from('{"nope":1}'), "v/1/devA/1")]));
  const r = await readNewChunks(dir, "v", ring, {}, "devB", by);
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devA ?? 0).toBe(0);
});

const ring2: Keyring = { vaultId: "v", keys: { 1: [key], 2: [newVaultKey()] }, sign: signer.priv };
it("writes in the current epoch and opens with a keyring holding it", async () => {
  await writeChunk(dir, "v", "devA", 1, ring2, [rec("a")]);
  expect((await readFile(chunk(dir, "devA", 1))).readUInt32BE(0)).toBe(2);
  expect((await readChunk(dir, "v", ring2, "devA", 1, by))?.epoch).toBe(2);
  expect(await readChunk(dir, "v", ring, "devA", 1, by)).toBeNull();
});
it("binds the epoch prefix: changing it fails to open", async () => {
  await writeChunk(dir, "v", "devA", 1, ring2, [rec("a")]);
  const b = await readFile(chunk(dir, "devA", 1));
  b.writeUInt32BE(1, 0);
  await writeFile(chunk(dir, "devA", 1), b);
  expect(await readChunk(dir, "v", ring2, "devA", 1, by)).toBeNull();
});
it("accept false stops that device like an unopenable chunk", async () => {
  await writeChunk(dir, "v", "devA", 1, ring2, [rec("a")]);
  const r = await readNewChunks(dir, "v", ring2, {}, "devB", by, (_d, _s, epoch) => epoch < 2);
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devA ?? 0).toBe(0);
});
it("a chunk under 4 bytes, or naming an epoch the keyring lacks, does not open", async () => {
  await writeChunk(dir, "v", "devA", 1, ring, [rec("a")]);
  await writeFile(chunk(dir, "devA", 1), Buffer.from([0, 0, 1]));
  expect(await readChunk(dir, "v", ring, "devA", 1, by)).toBeNull();
  const b = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.alloc(40)]);
  await writeFile(chunk(dir, "devA", 1), b);
  expect(await readChunk(dir, "v", ring, "devA", 1, by)).toBeNull();
});
it("a chunk not signed by one of the given keys does not open, and stops that device", async () => {
  await writeChunk(dir, "v", "devA", 1, { ...ring, sign: newSigner().priv }, [rec("a")]);
  expect(await readChunk(dir, "v", ring, "devA", 1, by)).toBeNull();
  const r = await readNewChunks(dir, "v", ring, {}, "devB", by);
  expect(ids(r)).toEqual([]);
  expect(r.cursors.devA ?? 0).toBe(0);
});
it("a chunk whose signer is known is checked before any key is looked up", async () => {
  await writeChunk(dir, "v", "devA", 1, ring, [rec("a")]);
  let looked = 0;
  const counting = { ...ring, keys: new Proxy(ring.keys, { get: (t, p) => { looked++; return Reflect.get(t, p); } }) };
  expect(await readChunk(dir, "v", counting, "devA", 1, () => [newSigner().pub])).toBeNull();
  expect(looked).toBe(0);
});
it("an epoch with two keys (rotations at once) opens a chunk sealed with either", async () => {
  const other = newVaultKey();
  await writeChunk(dir, "v", "devA", 1, { ...ring, keys: { 1: [other, key] } }, [rec("a")]);
  await writeChunk(dir, "v", "devA", 2, ring, [rec("b")]);
  const both: Keyring = { ...ring, keys: { 1: [key, other] } };
  expect((await readChunk(dir, "v", both, "devA", 1, by))?.records.map((r) => r.id)).toEqual(["a"]);
  expect((await readChunk(dir, "v", both, "devA", 2, by))?.records.map((r) => r.id)).toEqual(["b"]);
  expect(await readChunk(dir, "v", ring, "devA", 1, by)).toBeNull();
});
