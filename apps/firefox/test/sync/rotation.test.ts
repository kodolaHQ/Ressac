import { createPrivateKey, sign } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSync, encodeKeyring, type Sync } from "../../host/sync/engine.ts";
import { readChunk, writeChunk, type Keyring } from "../../host/sync/log.ts";
import { newIdentity, signerPub, wrap } from "../../host/sync/wrap.ts";
import type { SyncRecord } from "../../shared/sync.ts";

type Store = { v: string | null; read(): Promise<string | null>; write(x: string): Promise<void>; remove(): Promise<void> };

let root: string;
let folder: string;
let vault: string;
const stores: Record<string, Store> = {};
const got: Record<string, SyncRecord[]> = {};
const running: Sync[] = [];

const newStore = (): Store => {
  let v: string | null = null;
  return { get v() { return v; }, read: async () => v, write: async (x) => { v = x; }, remove: async () => { v = null; } };
};
/** Each engine has its own key store: keys reach it only through pairing or rotation. `store` reuses one (a restart). */
const engine = (name: string, store = newStore()) => {
  got[name] = [];
  stores[name] = store;
  const s = createSync({ dataDir: join(root, name), appVersion: "1.0.0", key: store, apply: (r) => got[name]!.push(...r.filter((x) => x.kind !== "device" && x.kind !== "rotation")), pollMs: 20, device: { name, platform: "linux" } });
  running.push(s);
  return s;
};
const ring = (name: string) => JSON.parse(Buffer.from(stores[name]!.v!, "base64").toString());
const keyring = (name: string): Keyring => {
  const r = ring(name);
  return { vaultId: r.vaultId, keys: Object.fromEntries(Object.entries(r.keys as Record<string, string | string[]>).map(([e, b]) => [e, (Array.isArray(b) ? b : [b]).map((x) => Buffer.from(x, "base64"))])), ...(r.sign ? { sign: Buffer.from(r.sign, "base64") } : {}) };
};
/** A key file as device `name` would sign it (blob ‖ Ed25519 over info ‖ blob), or the bare blob when its keyring has no signing key. */
const signedBy = (name: string, info: string, blob: Buffer) => {
  const k = keyring(name).sign;
  return k ? Buffer.concat([blob, sign(null, Buffer.concat([Buffer.from(info), blob]), createPrivateKey({ key: k, format: "der", type: "pkcs8" }))]) : blob;
};
const selfId = async (s: Sync) => (await s.devices()).find((d) => d.self)!.id;
const ids = (name: string) => got[name]!.map((r) => r.id);
const files = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
const chunksOf = async (id: string) => (await readdir(join(vault, "devices", id))).filter((f) => f.endsWith(".chunk")).sort();
const epochOf = async (id: string, file: string) => (await readFile(join(vault, "devices", id, file))).readUInt32BE(0);
const known = async (name: string) => JSON.parse(await readFile(join(root, name, "sync", "state.json"), "utf8")).known;

/** Pair a new device through `approver`, then stop its poll so the test drives its scans. */
const pair = async (approver: Sync, name: string) => {
  const s = engine(name);
  const st = await s.join(folder);
  if (st.kind !== "joining") throw new Error(st.kind);
  const id = (await files(join(vault, "devices"))).find((f) => f.endsWith("join.json"))!.split("/").at(-2)!;
  expect(await approver.approve(id, st.code)).toBe("ok");
  await s.start();
  await expect.poll(() => s.status().kind, { timeout: 10_000 }).toBe("on");
  await expect.poll(async () => { await approver.scan(); return (await approver.devices()).some((d) => d.id === id); }, { timeout: 10_000 }).toBe(true);
  s.stop();
  return { s, id };
};
/** A creator and two paired devices, every one knowing the others. */
const three = async () => {
  const A = engine("A");
  await A.enable(folder);
  const B = await pair(A, "B"), C = await pair(A, "C");
  for (const s of [B.s, C.s, A]) await s.scan();
  return { A, aId: await selfId(A), B: B.s, bId: B.id, C: C.s, cId: C.id };
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ressac-rotation-"));
  folder = join(root, "cloud");
  vault = join(folder, "Ressac Sync");
});
afterEach(() => { running.splice(0).forEach((s) => s.stop()); });

it("removing a device rotates the key: the others go on, the removed one reads nothing new and its later chunks are ignored", async () => {
  const { A, aId, B, C, cId } = await three();
  await A.put([{ kind: "setting", id: "before", data: 1 }]);
  await B.scan(); await C.scan();
  expect(ids("C")).toContain("before");

  expect(await A.remove(cId)).toBe("ok");
  expect(Object.keys(ring("A").keys).sort()).toEqual(["1", "2"]);
  expect((await A.devices()).map((d) => d.id)).not.toContain(cId);
  await expect(readFile(join(vault, "devices", aId, "keys", "2", `${cId}.key`))).rejects.toThrow();

  await B.scan();
  expect(Object.keys(ring("B").keys).sort()).toEqual(["1", "2"]);
  expect(ring("B").keys).toEqual(ring("A").keys);
  await A.put([{ kind: "setting", id: "a1", data: 1 }]);
  await B.put([{ kind: "setting", id: "b1", data: 1 }]);
  await A.scan(); await B.scan();
  expect(ids("B")).toContain("a1");
  expect(ids("A")).toContain("b1");

  await C.scan();
  expect(ids("C")).not.toContain("a1");
  expect(ids("C")).not.toContain("b1");
  expect(Object.keys(ring("C").keys)).toEqual(["1"]);

  // The removed device keeps writing with the key it kept: nobody takes it.
  await C.put([{ kind: "setting", id: "c1", data: 1 }]);
  expect(await epochOf(cId, (await chunksOf(cId)).at(-1)!)).toBe(1);
  await A.scan(); await B.scan();
  expect(ids("A")).not.toContain("c1");
  expect(ids("B")).not.toContain("c1");
  expect((await known("A"))["setting/c1"]).toBeUndefined();

  // Old chunks still open with the two-epoch keyring.
  expect(await readChunk(vault, ring("A").vaultId, keyring("A"), aId, 1, () => [signerPub(keyring("A").sign!)])).not.toBeNull();
});

it("a device off during the removal learns the new key and re-sends what it wrote in the old epoch", async () => {
  const { A, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  // B has not scanned: it still writes in epoch 1, after the cut.
  await B.put([{ kind: "setting", id: "offline", data: 1 }]);
  expect(await epochOf(bId, (await chunksOf(bId)).at(-1)!)).toBe(1);
  // Signed by B, a live member: A takes it even past the cut.
  await A.scan();
  expect(ids("A")).toContain("offline");
  await B.scan();
  expect(Object.keys(ring("B").keys).sort()).toEqual(["1", "2"]);
  expect(await epochOf(bId, (await chunksOf(bId)).at(-1)!)).toBe(2);
  await A.scan();
  expect(ids("A")).toContain("offline");
  // And B keeps reading A afterwards.
  await A.put([{ kind: "setting", id: "after", data: 1 }]);
  await B.scan();
  expect(ids("B")).toContain("after");
});

it("a device paired after a removal reads the whole history", async () => {
  const { A, B, cId } = await three();
  await A.put([{ kind: "setting", id: "old-a", data: 1 }]);
  await B.put([{ kind: "setting", id: "old-b", data: 1 }]);
  await A.scan();
  expect(await A.remove(cId)).toBe("ok");
  await A.put([{ kind: "setting", id: "new-a", data: 1 }]);
  const D = await pair(A, "D");
  await expect.poll(async () => { await D.s.scan(); return ids("D").sort(); }, { timeout: 10_000 }).toEqual(["new-a", "old-a", "old-b"]);
});

it("removing itself or an unknown device is refused", async () => {
  const A = engine("A");
  await A.enable(folder);
  expect(await A.remove(await selfId(A))).toBe("refused");
  expect(await A.remove("nobody")).toBe("refused");
  expect(Object.keys(ring("A").keys)).toEqual(["1"]);
});

it("a key file planted by the cloud in a member's folder is not picked up", async () => {
  const { aId, B, bId } = await three();
  const pub = Buffer.from((await known("A"))[`device/${bId}`].data.pub, "base64");
  const planted = join(vault, "devices", aId, "keys", "2", `${bId}.key`);
  await mkdir(join(vault, "devices", aId, "keys", "2"), { recursive: true });
  await writeFile(planted, wrap(pub, Buffer.alloc(32, 9), `ressac-key/${ring("A").vaultId}/2/${bId}`));
  await B.scan();
  expect(Object.keys(ring("B").keys)).toEqual(["1"]);
  expect(B.status().kind).toBe("on");
});

it("a rotation that would overflow the key store fails clearly and writes nothing", async () => {
  const A = engine("A");
  await A.enable(folder);
  const aId = await selfId(A);
  const r = ring("A");
  const fill = (n: number) => ({ vaultId: r.vaultId, identity: Buffer.from(r.identity, "base64"), sign: Buffer.from(r.sign, "base64"), keys: Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, [Buffer.alloc(32, i)]])) });
  let n = 1;
  const fits = (k: number) => { try { encodeKeyring(fill(k)); return true; } catch { return false; } };
  while (fits(n + 1)) n++;
  // Identity and signing key included, the store still holds dozens of epochs.
  expect(n).toBeGreaterThanOrEqual(40);
  await stores.A!.write(encodeKeyring(fill(n)));
  A.stop();
  const A2 = engine("A", stores.A!);
  await A2.start(); A2.stop();
  const before = stores.A!.v, chunks = await chunksOf(aId);
  await expect(A2.rotate()).rejects.toThrow(/trop long/);
  expect(A2.status().kind).toBe("error");
  expect(stores.A!.v).toBe(before);
  expect(await chunksOf(aId)).toEqual(chunks);
  await expect(readdir(join(vault, "devices", aId, "keys", String(n + 1)))).rejects.toThrow();
});

it("a crash before the rotator stored its keyring is finished on its next scan", async () => {
  const { A, B, cId } = await three();
  const store = stores.A!, write = store.write;
  store.write = async () => { throw new Error("crash"); };
  await expect(A.remove(cId)).rejects.toThrow("crash");
  store.write = write;
  expect(Object.keys(ring("A").keys)).toEqual(["1"]);
  A.stop();
  const A2 = engine("A", store);
  await A2.start(); A2.stop();
  await A2.scan();
  expect(Object.keys(ring("A").keys).sort()).toEqual(["1", "2"]);
  await B.scan();
  expect(ring("B").keys).toEqual(ring("A").keys);
  await A2.put([{ kind: "setting", id: "healed", data: 1 }]);
  await B.scan();
  expect(ids("B")).toContain("healed");
  expect((await A2.devices()).map((d) => d.id)).not.toContain(cId);
});

it("a removed device's key files, in its own folder or a member's, never become the vault key", async () => {
  // readdir order decides which folder is looked at first: a few vaults cover the orders.
  for (let run = 0; run < 3; run++) {
    root = await mkdtemp(join(tmpdir(), "ressac-rotation-"));
    folder = join(root, "cloud");
    vault = join(folder, "Ressac Sync");
    const { A, B, bId, cId } = await three();
    const k1 = keyring("C"), info = `ressac-key/${k1.vaultId}/2/${bId}`;
    const pub = Buffer.from((await known("C"))[`device/${bId}`].data.pub, "base64");
    for (const w of [bId, cId]) {
      await mkdir(join(vault, "devices", w, "keys", "2"), { recursive: true });
      await writeFile(join(vault, "devices", w, "keys", "2", `${bId}.key`), signedBy("C", info, wrap(pub, Buffer.alloc(32, 7), info, firstKey(k1.keys[1]))));
    }
    expect(await A.remove(cId)).toBe("ok");
    await B.scan();
    expect(ring("B").keys["2"]).toBe(ring("A").keys["2"]);
    running.splice(0).forEach((s) => s.stop());
  }
});

it("chunks a removed device plants at a member's next seqs do not hide that member's later writes", async () => {
  const { A, aId, B, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  await B.scan();
  const next = (await chunksOf(aId)).length, kc = keyring("C");
  for (let i = 1; i <= 5; i++) await writeChunk(vault, kc.vaultId, aId, next + i, kc, [{ kind: "setting", id: "junk", v: { c: 1, d: aId }, data: 0 }]);
  await B.scan();
  await A.put([{ kind: "setting", id: "a-real", data: 1 }]);
  await A.put([{ kind: "setting", id: "a-real2", data: 1 }]);
  await B.scan();
  expect(ids("B")).toContain("a-real");
  expect(ids("B")).toContain("a-real2");
  expect(ids("B")).not.toContain("junk");
});

it("a chunk a removed device plants in a member's folder is not folded back when that member restarts", async () => {
  const { A, B, bId, cId } = await three();
  await A.put([{ kind: "setting", id: "x", data: "v1" }]);
  await B.scan();
  expect(await A.remove(cId)).toBe("ok");
  await B.scan();
  const kc = keyring("C");
  await writeChunk(vault, kc.vaultId, bId, (await chunksOf(bId)).length + 1, kc, [{ kind: "setting", id: "x", v: { c: 1e12, d: bId }, data: "forged" }]);
  B.stop();
  const B2 = engine("B", stores.B!);
  await B2.start(); B2.stop();
  await A.put([{ kind: "setting", id: "x", data: "v2" }]);
  await B2.scan();
  expect((await known("B"))["setting/x"].data).toBe("v2");
});

it("a rotation record from a writer that is not a member is ignored", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  const ka = keyring("A");
  await writeChunk(vault, ka.vaultId, "intruder", 1, ka, [{ kind: "rotation", id: "2", v: { c: 1e9, d: "intruder" }, data: { cut: { [aId]: 0, [bId]: 0 } } }]);
  await B.scan();
  const rotations = async (name: string) => JSON.parse(await readFile(join(root, name, "sync", "state.json"), "utf8")).rotations;
  expect((await rotations("B"))["2"]).toEqual((await rotations("A"))["2"]);
});

it("a device off during two rotations in a row catches up on both and re-sends", async () => {
  const { A, B, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  await A.rotate();
  await B.put([{ kind: "setting", id: "offline", data: 1 }]);
  await B.scan();
  expect(Object.keys(ring("B").keys).sort()).toEqual(["1", "2", "3"]);
  expect(ring("B").keys).toEqual(ring("A").keys);
  await A.scan();
  expect(ids("A")).toContain("offline");
  await A.put([{ kind: "setting", id: "after", data: 1 }]);
  await B.scan();
  expect(ids("B")).toContain("after");
});

it("a removal whose first key file could not be written is finished on the next scan, the removed device left out", async () => {
  const { A, aId, B, cId } = await three();
  // A keys folder that takes no new entry: the first key file write fails.
  const keys = join(vault, "devices", aId, "keys");
  await mkdir(keys, { recursive: true });
  await chmod(keys, 0o500);
  try {
    await expect(A.remove(cId)).rejects.toThrow();
    expect(A.status().kind).toBe("error");
  } finally { await chmod(keys, 0o700); }
  await A.scan();
  expect(Object.keys(ring("A").keys).sort()).toEqual(["1", "2"]);
  await expect(readFile(join(vault, "devices", aId, "keys", "2", `${cId}.key`))).rejects.toThrow();
  await B.scan();
  expect(ring("B").keys).toEqual(ring("A").keys);
  expect((await A.devices()).map((d) => d.id)).not.toContain(cId);
});

it("old history a removed device rewrites does not fool a device paired after the removal", async () => {
  const { A, aId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  const kc = keyring("C"), record = (await known("A"))[`device/${cId}`];
  // The last epoch-1 chunk of A holds C's tombstone.
  const files = await chunksOf(aId);
  let seq = files.length;
  while ((await epochOf(aId, files[seq - 1]!)) !== 1) seq--;
  const prev = (await known("C"))[`device/${cId}`].data;
  await writeChunk(vault, kc.vaultId, aId, seq, kc, [
    { kind: "device", id: cId, v: { c: 1e9, d: aId }, data: prev ?? record?.data },
    { kind: "setting", id: "injected", v: { c: 1e9, d: aId }, data: 1 },
  ]);
  const D = await pair(A, "D");
  await D.s.scan();
  expect((await D.s.devices()).map((d) => d.id)).not.toContain(cId);
  expect(ids("D")).not.toContain("injected");
});

/** The first key of an epoch, whether the keyring holds one key or a list per epoch. */
const firstKey = (x: unknown): Buffer => (Array.isArray(x) ? x[0] : x) as Buffer;
/** A fresh vault for one more run of a scenario. */
const freshVault = async () => {
  running.splice(0).forEach((s) => s.stop());
  root = await mkdtemp(join(tmpdir(), "ressac-rotation-"));
  folder = join(root, "cloud");
  vault = join(folder, "Ressac Sync");
};
/** After A removed C, C (still holding key 1 and its signing key) mints puppet P from its own folder and hands B a key of its own, from its folder and P's. */
const puppet = async (tombstoneA: boolean) => {
  const t = await three();
  expect(await t.A.remove(t.cId)).toBe("ok");
  const kc = keyring("C"), pid = newIdentity(), evil = Buffer.alloc(32, 7);
  const info = `ressac-key/${kc.vaultId}/2/${t.bId}`, bPub = (await known("A"))[`device/${t.bId}`].data.pub;
  await writeChunk(vault, kc.vaultId, t.cId, (await chunksOf(t.cId)).length + 1, kc, [
    { kind: "device", id: "P", v: { c: 1e9, d: t.cId }, data: { name: "P", platform: "linux", pub: pid.pub.toString("base64"), sig: signerPub(kc.sign!).toString("base64"), joined: "pairing", by: t.cId } },
    ...(tombstoneA ? [{ kind: "device", id: t.aId, v: { c: 1e9, d: t.cId }, del: true as const }] : []),
  ]);
  for (const w of [t.cId, "P"]) {
    await mkdir(join(vault, "devices", w, "keys", "2"), { recursive: true });
    await writeFile(join(vault, "devices", w, "keys", "2", `${t.bId}.key`), signedBy("C", info, wrap(Buffer.from(bPub, "base64"), evil, info, firstKey(kc.keys[1]))));
  }
  await t.B.scan();
  return { ...t, evil: evil.toString("base64"), list: (await t.B.devices()).map((d) => d.id) };
};

it("a removed device's puppet and key file reach no device that has not read the removal yet, whatever the folder order", async () => {
  for (let run = 0; run < 3; run++) {
    await freshVault();
    const { aId, B, evil, list } = await puppet(false);
    expect(list).not.toContain("P");
    expect(list).toContain(aId);
    expect(ring("B").keys["2"]).not.toBe(evil);
    expect(ring("B").keys["2"]).toBe(ring("A").keys["2"]);
    expect(B.status().kind).toBe("on");
  }
});

it("a removed device that tombstones its remover leaves the stale device in error, never hijacked", async () => {
  for (let run = 0; run < 3; run++) {
    await freshVault();
    const { aId, B, evil, list } = await puppet(true);
    expect(B.status()).toMatchObject({ kind: "error", message: expect.stringContaining("Conflit") });
    expect(list).toContain(aId);
    expect(list).not.toContain("P");
    expect(ring("B").keys["2"]).not.toBe(evil);
  }
});

it("a removed device cannot turn an open approval into a member", async () => {
  const { A, aId, B, bId, cId } = await three();
  const J = engine("J");
  const st = await J.join(folder);
  if (st.kind !== "joining") throw new Error(st.kind);
  const jId = (await files(join(vault, "devices"))).find((f) => f.endsWith("join.json"))!.split("/").at(-2)!;
  expect(await B.approve(jId, st.code)).toBe("ok");
  const jPub = JSON.parse(await readFile(join(vault, "devices", jId, "join.json"), "utf8")).pub;
  expect(await A.remove(cId)).toBe("ok");
  const kc = keyring("C"), evil = Buffer.alloc(32, 7), info = `ressac-key/${kc.vaultId}/2/${bId}`;
  await writeChunk(vault, kc.vaultId, jId, 1, kc, [
    { kind: "device", id: jId, v: { c: 1, d: jId }, data: { name: "J", platform: "linux", pub: jPub, sig: signerPub(kc.sign!).toString("base64"), joined: "pairing", by: bId, proof: Buffer.alloc(32).toString("base64") } },
    { kind: "device", id: aId, v: { c: 1e9, d: jId }, del: true },
    { kind: "setting", id: "forged", v: { c: 1e9, d: jId }, data: 1 },
  ]);
  const bPub = (await known("A"))[`device/${bId}`].data.pub;
  await mkdir(join(vault, "devices", jId, "keys", "2"), { recursive: true });
  await writeFile(join(vault, "devices", jId, "keys", "2", `${bId}.key`), signedBy("C", info, wrap(Buffer.from(bPub, "base64"), evil, info, firstKey(kc.keys[1]))));
  await B.scan();
  const list = (await B.devices()).map((d) => d.id);
  expect(list).not.toContain(jId);
  expect(list).toContain(aId);
  expect(ring("B").keys["2"]).toBe(ring("A").keys["2"]);
  expect(ids("B")).not.toContain("forged");
  await A.scan();
  expect((await A.devices()).map((d) => d.id)).not.toContain(jId);
});

it("two removals at once on two devices end in one key that neither removed device can open", async () => {
  const A = engine("A");
  await A.enable(folder);
  const B = await pair(A, "B"), C = await pair(A, "C"), D = await pair(A, "D");
  for (const s of [B.s, C.s, D.s, A, B.s]) await s.scan();
  expect(await A.remove(C.id)).toBe("ok");
  expect(await B.s.remove(D.id)).toBe("ok");
  for (let r = 0; r < 4; r++) { await A.scan(); await B.s.scan(); }
  const last = Math.max(...Object.keys(ring("A").keys).map(Number));
  expect(last).toBeGreaterThanOrEqual(3);
  expect(ring("B").keys[String(last)]).toEqual(ring("A").keys[String(last)]);
  await A.put([{ kind: "setting", id: "from-a", data: 1 }]);
  await B.s.put([{ kind: "setting", id: "from-b", data: 1 }]);
  await A.scan(); await B.s.scan();
  expect(ids("A")).toContain("from-b");
  expect(ids("B")).toContain("from-a");
  expect(A.status().kind).toBe("on");
  expect(B.s.status().kind).toBe("on");
  const keyFiles = (await files(join(vault, "devices"))).filter((f) => f.includes(`/keys/${last}/`));
  expect(keyFiles.some((f) => f.endsWith(`${C.id}.key`) || f.endsWith(`${D.id}.key`))).toBe(false);
  await C.s.scan(); await D.s.scan();
  expect(ring("C").keys[String(last)]).toBeUndefined();
  expect(ring("D").keys[String(last)]).toBeUndefined();
});

it("a second key change while one is pending adds its exclusion instead of replacing it", async () => {
  const { A, aId, bId, cId } = await three();
  const dir = join(vault, "devices", aId);
  await chmod(dir, 0o500);
  try {
    await expect(A.rotate(cId)).rejects.toThrow();
    await expect(A.rotate(bId)).rejects.toThrow();
  } finally { await chmod(dir, 0o700); }
  await A.scan();
  // The first attempt may have stored its key already: then the merged one moves to the next epoch.
  const last = Math.max(...Object.keys(ring("A").keys).map(Number));
  expect(last).toBeGreaterThanOrEqual(2);
  const made = await readdir(join(dir, "keys", String(last)));
  expect(made).toContain(`${aId}.key`);
  expect(made).not.toContain(`${cId}.key`);
  expect(made).not.toContain(`${bId}.key`);
});

const listed = async (s: Sync, id: string) => (await s.devices()).some((d) => d.id === id);
const lastEpoch = (name: string) => Math.max(...Object.keys(ring(name).keys).map(Number));

it("a removal holds against a device record with a higher version: the removed device gets no later key", async () => {
  const { A, B, bId, cId } = await three();
  const kc = keyring("C"), self = (await known("C"))[`device/${cId}`].data;
  // C, still a member, renames itself with a huge counter; B reads it, A does not before removing C.
  await writeChunk(vault, kc.vaultId, cId, (await chunksOf(cId)).length + 1, kc, [{ kind: "device", id: cId, v: { c: 1e9, d: cId }, data: { ...self, name: "C2" } }]);
  await B.scan();
  expect(await A.remove(cId)).toBe("ok");
  for (let r = 0; r < 3; r++) { await B.scan(); await A.scan(); }
  expect(await listed(B, cId)).toBe(false);
  await B.rotate();
  await expect(readFile(join(vault, "devices", bId, "keys", String(lastEpoch("B")), `${cId}.key`))).rejects.toThrow();
});

it("a removal holds against an honest rename the removed device made meanwhile", async () => {
  const { A, B, C, cId } = await three();
  for (let i = 0; i < 30; i++) await C.put([{ kind: "setting", id: `c${i}`, data: i }]);
  await C.put([{ kind: "device", id: cId, data: { name: "C renamed" } }]);
  await B.scan();
  expect(await A.remove(cId)).toBe("ok");
  for (let r = 0; r < 3; r++) { await B.scan(); await A.scan(); }
  expect(await listed(B, cId)).toBe(false);
  expect(await listed(A, cId)).toBe(false);
});

it("a cut a removed device wrote for itself while a member does not let its later chunks in", async () => {
  const { A, B, C, cId } = await three();
  await C.rotate();
  const kc = keyring("C"), seq = (await chunksOf(cId)).length;
  const c = await readChunk(vault, kc.vaultId, kc, cId, seq, () => [signerPub(kc.sign!)]);
  await writeChunk(vault, kc.vaultId, cId, seq, kc, c!.records.map((r) => (r.kind === "rotation" ? { ...r, data: { cut: { ...(r.data as { cut: object }).cut, [cId]: 1e6 } } } : r)));
  for (let r = 0; r < 2; r++) { await A.scan(); await B.scan(); }
  expect(await A.remove(cId)).toBe("ok");
  for (let r = 0; r < 2; r++) { await A.scan(); await B.scan(); }
  const old: Keyring = { vaultId: kc.vaultId, keys: { 1: kc.keys[1]! }, sign: kc.sign };
  await writeChunk(vault, kc.vaultId, cId, (await chunksOf(cId)).length + 1, old, [{ kind: "setting", id: "injected", v: { c: 1e9, d: cId }, data: 1 }]);
  for (let r = 0; r < 2; r++) { await A.scan(); await B.scan(); }
  expect(ids("A")).not.toContain("injected");
  expect(ids("B")).not.toContain("injected");
});

it("while in conflict a device writes nothing, even after a restart", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  const kc = keyring("C");
  await writeChunk(vault, kc.vaultId, cId, (await chunksOf(cId)).length + 1, kc, [{ kind: "device", id: aId, v: { c: 1e9, d: cId }, del: true }]);
  await B.scan();
  expect(B.status().kind).toBe("error");
  const before = await chunksOf(bId);
  await B.put([{ kind: "setting", id: "secret", data: 42 }]);
  expect(B.status().kind).toBe("error");
  expect(await chunksOf(bId)).toEqual(before);
  B.stop();
  const B2 = engine("B", stores.B!);
  await B2.start(); B2.stop();
  await B2.put([{ kind: "setting", id: "secret", data: 43 }]);
  expect(B2.status().kind).toBe("error");
  expect(await chunksOf(bId)).toEqual(before);
});

it("a mutual removal read across two passes is a conflict, whichever tombstone arrives first", async () => {
  for (const first of ["C", "A"] as const) {
    await freshVault();
    const { A, aId, B, cId } = await three();
    const before = (await chunksOf(aId)).length;
    expect(await A.remove(cId)).toBe("ok");
    const hidden = join(root, "hidden");
    await mkdir(hidden);
    // First "C": all of A's removal held back; first "A": only A's rotation chunk held back.
    const held = (await chunksOf(aId)).slice(first === "C" ? before : -1);
    for (const f of held) await rename(join(vault, "devices", aId, f), join(hidden, f));
    const kc = keyring("C"), tomb = { kind: "device", id: aId, v: { c: 1e9, d: cId }, del: true as const };
    if (first === "A") await B.scan();
    await writeChunk(vault, kc.vaultId, cId, (await chunksOf(cId)).length + 1, kc, [tomb]);
    await B.scan();
    if (first === "C") for (const f of held) await rename(join(hidden, f), join(vault, "devices", aId, f));
    for (let r = 0; r < 2; r++) await B.scan();
    expect(B.status()).toMatchObject({ kind: "error", message: expect.stringContaining("Conflit") });
  }
});
