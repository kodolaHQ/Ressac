import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
// First: its mock of randomUUID must be in place before the engine loads.
import { harness } from "./harness.ts";
import { encodeKeyring, pick, type Sync } from "../../host/sync/engine.ts";
import { type Gen, writeChunk, writeDurable } from "../../host/sync/log.ts";
import { newIdentity, newSigner, signFile, wrap } from "../../host/sync/wrap.ts";
import { SyncChangesSchema, type SyncRecord } from "../../shared/sync.ts";

const h = harness("ressac-gen-");
const { engine, pair, three, ring, state, signer, gen, chunksOf, ids } = h;

const listed = async (s: Sync, id: string) => (await s.devices()).some((d) => d.id === id);
const setting = (id: string, data: unknown = 1) => ({ kind: "setting", id, data });
/** The key every forged generation below is sealed with: the removed device holds it. */
const EVIL = Buffer.alloc(32, 7);

/** A key file for `member` in generation `id`, as the holder of `sign` and of the key of generation `from` makes it: `key` wrapped to the member's public key, signed. */
const keyFile = async (o: { vaultId: string; id: string; from: string; salt: string; sign: Buffer; key?: Buffer }, member: string, pub: string) => {
  const info = `ressac-gen/${o.vaultId}/${o.id}/${member}`;
  await writeDurable(join(h.vault, "gens", o.id, "keys", `${member}.key`), signFile(o.sign, `${info}/from/${o.from}`, wrap(Buffer.from(pub, "base64"), o.key ?? EVIL, info, Buffer.from(o.salt, "base64"))));
};
/** A generation opened by hand with what device `name` holds (its signing key, the key of the generation it is on): key files and a gen record for `members`, in one snapshot chunk. `on`: opened from that generation instead (one forged before, whose key is EVIL). */
const forge = async (name: string, members: string[], from?: string, on?: string) => {
  const s = await state(name), parent = on ?? s.gen, id = `${Number(parent.split("-")[0]) + 1}-${s.deviceId}`;
  const o = { vaultId: s.vaultId, id, from: from ?? parent, salt: on ? EVIL.toString("base64") : ring(name).gens[s.gen]!, sign: signer(name) };
  for (const m of members) await keyFile(o, m, s.pins[m]!.pub);
  await writeChunk({ dir: join(h.vault, "gens", id), vaultId: s.vaultId, id, key: EVIL }, s.deviceId, 1, o.sign, [{ kind: "gen", id, v: { c: 1e9, d: s.deviceId }, data: { from: o.from, members: Object.fromEntries(members.map((m) => [m, s.pins[m]!])) } }]);
  return id;
};
/** Keep a generation's folder out of the cloud folder until the returned function is called: files another device has not received yet. */
const hold = async (id: string) => {
  const away = join(h.root, `held-${id}`);
  await rename(join(h.vault, "gens", id), away);
  return () => rename(away, join(h.vault, "gens", id));
};
/** These devices are on one generation, with one key, and each reads what the other writes now. */
let n = 0;
const together = async (...devs: [string, Sync][]) => {
  const g = (await state(devs[0]![0])).gen;
  for (const [name] of devs) {
    expect((await state(name)).gen).toBe(g);
    expect(ring(name).gens[g]).toBe(ring(devs[0]![0]).gens[g]);
  }
  const tag = `talk${n++}`;
  for (const [name, s] of devs) await s.put([setting(`${tag}-${name}`)]);
  for (let r = 0; r < 2; r++) for (const [, s] of devs) await s.scan();
  for (const [name, s] of devs) {
    expect(s.status().kind).toBe("on");
    for (const [other] of devs) if (other !== name) expect(ids(name)).toContain(`${tag}-${other}`);
  }
  return g;
};
/** No chunk of `id` in generation `g` is added by `f`. */
const writesNothing = async (g: string, id: string, f: () => Promise<unknown>) => {
  const before = await chunksOf(g, id);
  await f();
  expect(await chunksOf(g, id)).toEqual(before);
};

it("removing a device opens a generation: the others go on there, the removed one gets no key and reads nothing new", async () => {
  const { A, aId, B, bId, C, cId } = await three();
  await A.put([setting("before")]);
  await B.scan(); await C.scan();
  expect(ids("C")).toContain("before");

  expect(await A.remove(cId)).toBe("ok");
  const g1 = `1-${aId}`, g2 = `2-${aId}`;
  expect((await state("A")).gen).toBe(g2);
  expect(Object.keys(ring("A").gens).sort()).toEqual([g1, g2]);
  expect(await listed(A, cId)).toBe(false);
  expect((await readdir(join(h.vault, "gens", g2, "keys"))).sort()).toEqual([`${aId}.key`, `${bId}.key`].sort());

  await B.scan();
  expect(await listed(B, cId)).toBe(false);
  expect(await together(["A", A], ["B", B])).toBe(g2);
  expect(ids("B")).toContain("before");

  // The removed device sees a generation it has no key for: it stops, and writes nothing more.
  await C.scan();
  expect(C.status()).toEqual({ kind: "pairing-needed", folder: h.folder });
  expect(Object.keys(ring("C").gens)).toEqual([g1]);
  expect(ids("C").filter((x) => x.startsWith("talk"))).toEqual([]);
  await writesNothing(g1, cId, () => C.put([setting("c1")]));

  // A patched one writes on in the old generation with the key it kept: nobody reads it there.
  await writeChunk(await gen("C"), cId, (await chunksOf(g1, cId)).length + 1, signer("C"), [{ kind: "setting", id: "c2", v: { c: 1e9, d: cId }, data: 1 }]);
  await A.scan(); await B.scan();
  expect(ids("A")).not.toContain("c2");
  expect(ids("B")).not.toContain("c2");
});

it("a device off during the removal carries what it wrote in the old generation into the new one", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  // B has not scanned: it still writes in generation 1.
  await B.put([setting("offline")]);
  expect((await state("B")).gen).toBe(`1-${aId}`);
  await A.scan();
  expect(ids("A")).not.toContain("offline"); // A no longer reads generation 1
  await B.scan();
  expect((await chunksOf(`2-${aId}`, bId)).length).toBeGreaterThan(0);
  await A.scan();
  expect(ids("A")).toContain("offline");
  // Carried as it was written: same version on both sides.
  expect((await state("A")).known["setting/offline"]!.v).toEqual((await state("B")).known["setting/offline"]!.v);
  await together(["A", A], ["B", B]);
});

it("a change made on both sides of a removal ends on the newest version, never the carried one", async () => {
  const { A, B, cId } = await three();
  await B.put([setting("x", "old")]);
  await A.scan();
  await A.put([setting("x", "new")]);
  await B.put([setting("only-b")]);
  expect(await A.remove(cId)).toBe("ok");
  for (let r = 0; r < 2; r++) { await B.scan(); await A.scan(); }
  expect((await state("B")).known["setting/x"]!.data).toBe("new");
  expect((await state("A")).known["setting/x"]!.data).toBe("new");
  expect(ids("A")).toContain("only-b");
});

it("after two removals in a row, a device paired afterwards has all the data, from the snapshot", async () => {
  const { A, aId, B, C, cId } = await three();
  await A.put([setting("fromA")]);
  await C.put([setting("fromC")]);
  for (let r = 0; r < 2; r++) for (const s of [A, B, C]) await s.scan();
  expect(await A.remove(cId)).toBe("ok");
  await A.put([setting("fromA2")]);
  for (let r = 0; r < 2; r++) { await B.scan(); await A.scan(); }
  expect(await B.remove(aId)).toBe("ok");
  expect((await state("B")).gen).toMatch(/^3-/);
  const J = await pair(B, "J");
  await J.s.scan();
  expect(ids("J").sort()).toEqual(["fromA", "fromA2", "fromC"]);
  expect((await J.s.devices()).map((d) => d.name).sort()).toEqual(["B", "J"]);
  await together(["B", B], ["J", J.s]);
});

it("a snapshot too long for one chunk is entered whole, by a device that moves and by one paired later", async () => {
  const { A, aId, B, cId } = await three();
  for (const part of ["a", "b"]) await A.put(Array.from({ length: 1000 }, (_, i) => setting(`${part}${i}`, i)));
  expect(await A.remove(cId)).toBe("ok");
  expect((await chunksOf(`2-${aId}`, aId)).length).toBeGreaterThanOrEqual(3);
  await B.scan();
  expect((await state("B")).gen).toBe(`2-${aId}`);
  expect(ids("B")).toHaveLength(2000);
  const D = await pair(A, "D");
  await D.s.scan();
  expect(new Set(ids("D")).size).toBe(2000);
  // A put through the host cannot name a kind that would not come back out of a snapshot.
  expect(SyncChangesSchema.safeParse([{ kind: "a/b", id: "c" }]).success).toBe(false);
  expect(SyncChangesSchema.safeParse([{ kind: "setting", id: "a/b" }]).success).toBe(true);
});

it("removing itself or an unknown device is refused", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  expect(await A.remove(await h.selfId(A))).toBe("refused");
  expect(await A.remove("nobody")).toBe("refused");
  expect((await state("A")).gen).toMatch(/^1-/);
});

it("a keyring too long for the key store is refused, never truncated; a real one holds two generations and fits", async () => {
  const gens = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`${i + 1}-${"d".repeat(36)}`, Buffer.alloc(32, i)]));
  const id = newIdentity().priv, sign = newSigner().priv;
  expect(() => encodeKeyring({ vaultId: "v", gens, identity: id, sign })).toThrow(/trop long/);
  const { A, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  await B.scan();
  expect(await B.remove(await h.selfId(A))).toBe("ok");
  // Only the current generation and the one before are kept.
  expect(Object.keys(ring("B").gens).map((g) => g[0]).sort()).toEqual(["2", "3"]);
  expect(h.stores.B!.v!.length).toBeLessThan(3800);
  expect(await listed(B, bId)).toBe(true);
});

it("a removal whose keyring could not be stored is finished on the next scan", async () => {
  const { A, aId, B, cId } = await three();
  const store = h.stores.A!, write = store.write;
  store.write = async () => { throw new Error("crash"); };
  await expect(A.remove(cId)).rejects.toThrow("crash");
  expect(A.status().kind).toBe("error");
  store.write = write;
  expect((await state("A")).gen).toBe(`1-${aId}`);
  A.stop();
  const A2 = engine("A");
  await A2.start(); A2.stop();
  await A2.scan();
  expect((await state("A")).gen).toBe(`2-${aId}`);
  expect((await state("A")).creating).toBeUndefined();
  await B.scan();
  await together(["A", A2], ["B", B]);
  expect(await listed(A2, cId)).toBe(false);
});

it("a removal whose first key file could not be written is finished on the next scan, the removed device left out", async () => {
  const { A, aId, B, cId } = await three();
  // A generation folder that takes no entry: the first key file write fails.
  const dir = join(h.vault, "gens", `2-${aId}`);
  await mkdir(dir, { recursive: true });
  await chmod(dir, 0o500);
  try {
    await expect(A.remove(cId)).rejects.toThrow(/EACCES/);
    expect(A.status().kind).toBe("error");
  } finally { await chmod(dir, 0o700); }
  await A.scan();
  expect(await readdir(join(dir, "keys"))).not.toContain(`${cId}.key`);
  await B.scan();
  await together(["A", A], ["B", B]);
  expect(await listed(A, cId)).toBe(false);
});

it("a second removal while the first is stuck after its key files: retried with a new key, one generation, neither removed device keeps a key file", async () => {
  const { A, aId, B, bId, cId } = await three();
  const dir = join(h.vault, "gens", `2-${aId}`);
  // The snapshot's folder takes no entry: the key files go out, the snapshot does not.
  await mkdir(join(dir, "devices"), { recursive: true });
  await chmod(join(dir, "devices"), 0o500);
  let first: Buffer;
  try {
    await expect(A.remove(cId)).rejects.toThrow(/EACCES/);
    first = await readFile(join(dir, "keys", `${bId}.key`));
    await expect(A.remove(bId)).rejects.toThrow(/EACCES/);
    await expect(A.scan()).rejects.toThrow(/EACCES/);
  } finally { await chmod(join(dir, "devices"), 0o700); }
  await A.scan();
  await A.scan();
  expect((await state("A")).gen).toBe(`2-${aId}`);
  expect((await state("A")).creating).toBeUndefined();
  expect(await readdir(join(h.vault, "gens"))).toEqual([`1-${aId}`, `2-${aId}`].sort());
  expect(await readdir(join(dir, "keys"))).toEqual([`${aId}.key`]);
  expect((await A.devices()).map((d) => d.id)).toEqual([aId]);
  // B kept the key file of the first attempt: it opens nothing of the generation that went out.
  await writeDurable(join(dir, "keys", `${bId}.key`), first!);
  await B.scan();
  expect((await state("B")).gen).toBe(`1-${aId}`);
  expect(B.status().kind).toBe("pairing-needed");
});

it("a second removal after the first generation is out but not entered opens one more generation for it, and leaves the first as it is", async () => {
  const { A, aId, B, bId, cId } = await three();
  const store = h.stores.A!, write = store.write;
  store.write = async () => { throw new Error("crash"); };
  await expect(A.remove(cId)).rejects.toThrow("crash");
  // B is in it already: it is never sealed again, under any key.
  await B.scan();
  expect((await state("B")).gen).toBe(`2-${aId}`);
  const sealed = await Promise.all((await h.files(join(h.vault, "gens", `2-${aId}`))).map(async (f) => [f, (await readFile(f)).toString("base64")]));
  await expect(A.remove(bId)).rejects.toThrow("crash");
  store.write = write;
  await A.scan();
  for (const [f, bytes] of sealed) expect((await readFile(f!)).toString("base64")).toBe(bytes);
  expect((await state("A")).gen).toBe(`3-${aId}`);
  expect(await readdir(join(h.vault, "gens", `3-${aId}`, "keys"))).toEqual([`${aId}.key`]);
  expect((await A.devices()).map((d) => d.id)).toEqual([aId]);
});

it("two removals at once on two devices converge on one generation neither removed device can open, whichever id sorts first", async () => {
 for (const leads of ["ab", "ba"]) {
  await h.fresh();
  const A = engine("A");
  h.lead = leads[0]!;
  await A.enable(h.folder);
  const B = await pair(A, "B", { lead: leads[1] }), C = await pair(A, "C", { lead: "c" }), D = await pair(A, "D", { lead: "d" });
  for (const s of [B.s, C.s, D.s, A, B.s]) await s.scan();
  expect(await A.remove(C.id)).toBe("ok");
  expect(await B.s.remove(D.id)).toBe("ok");
  for (let r = 0; r < 3; r++) { await A.scan(); await B.s.scan(); }
  const g = await together(["A", A], ["B", B.s]);
  expect(g).toMatch(/^3-/);
  expect((await A.devices()).map((d) => d.name).sort()).toEqual(["A", "B"]);
  expect((await B.s.devices()).map((d) => d.name).sort()).toEqual(["A", "B"]);
  expect(await readdir(join(h.vault, "gens", g, "keys"))).toHaveLength(2);
  await C.s.scan(); await D.s.scan();
  for (const x of ["C", "D"]) expect(Object.keys(ring(x).gens).some((k) => k.startsWith("3-"))).toBe(false);
  // The generation that lost stays in the folder: weighed once, it is no fork to stop on as the vault moves on.
  expect(await A.remove(B.id)).toBe("ok");
  await A.scan();
  expect(A.status().kind).toBe("on");
  expect((await state("A")).gen).toMatch(/^4-/);
 }
});

/** Five devices; A removed C and B removed D at once, and E has received only the generation that loses (`leads`: how A's and B's ids sort). */
const split = async (leads: string) => {
  const A = engine("A");
  h.lead = leads[0]!;
  await A.enable(h.folder);
  const B = await pair(A, "B", { lead: leads[1] }), C = await pair(A, "C", { lead: "c" }), D = await pair(A, "D", { lead: "d" }), E = await pair(A, "E", { lead: "e" });
  for (const s of [B.s, C.s, D.s, E.s, A, B.s]) await s.scan();
  const aId = await h.selfId(A), [win, lose] = aId < B.id ? [aId, B.id] : [B.id, aId];
  expect(await A.remove(C.id)).toBe("ok");
  expect(await B.s.remove(D.id)).toBe("ok");
  // E receives the losing generation first.
  const release = await hold(`2-${win}`);
  await E.s.scan();
  expect((await state("E")).gen).toBe(`2-${lose}`);
  return { A, B: B.s, C, D, E: E.s, release, lose };
};

it("a device that entered the losing generation of two opened at once moves over to the winning one, whichever id sorts first", async () => {
 for (const leads of ["ab", "ba"]) {
  await h.fresh();
  const { A, B: Bs, E: Es, release } = await split(leads), B = { s: Bs }, E = { s: Es };
  await E.s.put([setting("in-loser")]);
  await release();
  for (let r = 0; r < 3; r++) for (const s of [A, B.s, E.s]) await s.scan();
  await together(["A", A], ["B", B.s], ["E", E.s]);
  expect(ids("A")).toContain("in-loser");
  expect((await E.s.devices()).map((d) => d.name).sort()).toEqual(["A", "B", "E"]);
 }
});

it("a generation built on the losing one before the winning one arrived: its devices stop on a conflict, they cannot cross over", async () => {
  for (const leads of ["ab", "ba"]) {
    await h.fresh();
    const { E, C, D, release, lose } = await split(leads);
    // The losing generation still lists the device the other one removed: E removes it, a third generation on the losing line.
    const left = (await listed(E, C.id)) ? C.id : D.id;
    expect(await E.remove(left)).toBe("ok");
    const eId = await h.selfId(E), at = `3-${eId}`;
    expect((await state("E")).gen).toBe(at);
    await E.scan();
    expect(E.status().kind).toBe("on");
    await release();
    await writesNothing(at, eId, async () => {
      await E.scan();
      expect(E.status()).toMatchObject({ kind: "error", message: expect.stringContaining("Conflit") });
      await E.put([setting("secret")]);
      expect(await E.remove(lose)).toBe("refused");
      E.stop();
      const E2 = engine("E");
      await E2.start(); E2.stop();
      expect(E2.status().kind).toBe("error");
    });
  }
});

it("a removed device that led a device two generations away before its removal arrived: conflict as soon as the remover's generation is visible, nothing more written", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  const release = await hold(`2-${aId}`);
  const g2 = await forge("C", [bId, cId]), g3 = await forge("C", [bId, cId], undefined, g2);
  await B.scan();
  expect((await state("B")).gen).toBe(g3);
  expect(B.status().kind).toBe("on");
  await release();
  await writesNothing(g3, bId, async () => {
    await B.scan();
    expect(B.status()).toMatchObject({ kind: "error", message: expect.stringContaining("Conflit") });
    await B.put([setting("secret")]);
    await B.scan();
    B.stop();
    const B2 = engine("B");
    await B2.start(); B2.stop();
    expect(B2.status().kind).toBe("error");
    expect(await B2.remove(cId)).toBe("refused");
  });
});

it("a crash between entering a generation's keyring write and its state save: the restart enters it, and never writes with a key its state does not name", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  const dir = join(h.root, "B", "sync");
  await chmod(dir, 0o500);
  try { await expect(B.scan()).rejects.toThrow(); } finally { await chmod(dir, 0o700); }
  expect(ring("B").gens[`2-${aId}`]).toBe(ring("A").gens[`2-${aId}`]);
  expect((await state("B")).gen).toBe(`1-${aId}`);
  // Still on the old generation, and writing there with the old key.
  await B.put([setting("between")]);
  expect(await chunksOf(`2-${aId}`, bId)).toEqual([]);
  B.stop();
  const B2 = engine("B");
  await B2.start(); B2.stop();
  await B2.scan();
  await A.scan();
  expect(ids("A")).toContain("between");
  await together(["A", A], ["B", B2]);
});

it("a crash after the last snapshot chunk, before the generation was entered: the generation is not sealed again, a device that entered it meanwhile stays in", async () => {
  const { A, aId, B, bId, cId } = await three();
  const store = h.stores.A!, write = store.write;
  store.write = async () => { throw new Error("crash"); };
  await expect(A.remove(cId)).rejects.toThrow("crash");
  store.write = write;
  A.stop();
  await B.scan();
  expect((await state("B")).gen).toBe(`2-${aId}`);
  const before = await Promise.all((await h.files(join(h.vault, "gens", `2-${aId}`))).filter((f) => !f.includes(`/${bId}/`)).map(async (f) => [f, (await readFile(f)).toString("base64")]));
  const A2 = engine("A");
  await A2.start(); A2.stop();
  await A2.scan();
  for (const [f, bytes] of before) expect((await readFile(f!)).toString("base64")).toBe(bytes);
  await together(["A", A2], ["B", B]);
});

it("files a removed device plants in the new generation are not read, and hide nothing", async () => {
  const { A, aId, B, bId, cId } = await three();
  await A.put([setting("x", "v1")]);
  await B.scan();
  expect(await A.remove(cId)).toBe("ok");
  await B.scan();
  const g2 = `2-${aId}`, old = await gen("C"), there: Gen = { ...old, dir: join(h.vault, "gens", g2), id: g2 };
  const forged = (d: string): SyncRecord[] => [{ kind: "setting", id: "x", v: { c: 1e12, d }, data: "forged" }, { kind: "device", id: aId, v: { c: 1e12, d }, del: true }];
  // In its own folder, and at the next seqs of A's and B's folders, sealed with the only key it has.
  await writeChunk(there, cId, 1, signer("C"), forged(cId));
  for (const id of [aId, bId]) for (let i = 1; i <= 3; i++) await writeChunk(there, id, (await chunksOf(g2, id)).length + 1, signer("C"), forged(id));
  await A.scan(); await B.scan();
  // B restarts: the chunks planted in its own folder are not folded back.
  B.stop();
  const B2 = engine("B");
  await B2.start(); B2.stop();
  await A.put([setting("x", "v2")]);
  await A.put([setting("a-later")]);
  await B2.scan();
  expect((await state("B")).known["setting/x"]!.data).toBe("v2");
  expect(ids("B")).toContain("a-later");
  expect(await listed(B2, aId)).toBe(true);
  await together(["A", A], ["B", B2]);
});

it("a key file planted over a member's own is not taken: the device stops writing instead of staying where the removed one reads", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  const s = await state("C"), g2 = `2-${aId}`, file = join(h.vault, "gens", g2, "keys", `${bId}.key`);
  // Signed by the removed device, then not signed at all (the cloud), then gone.
  for (const plant of ["signed", "bare", "none"]) {
    await keyFile({ vaultId: s.vaultId, id: g2, from: s.gen, salt: ring("C").gens[s.gen]!, sign: signer("C") }, bId, s.pins[bId]!.pub);
    if (plant === "bare") await writeFile(file, (await readFile(file)).subarray(0, -64));
    if (plant === "none") await rm(file);
    await B.scan();
    expect((await state("B")).gen).toBe(`1-${aId}`);
    expect(Object.values(ring("B").gens)).not.toContain(EVIL.toString("base64"));
    expect(B.status().kind).toBe("pairing-needed");
    await writesNothing(`1-${aId}`, bId, () => B.put([setting("secret")]));
  }
});

it("a generation opened by a device that is no member is ignored", async () => {
  const { A, aId, B, bId } = await three();
  const sb = await state("B"), out = newSigner(), id = `2-intruder`;
  const g: Gen = { dir: join(h.vault, "gens", id), vaultId: sb.vaultId, id, key: EVIL };
  await keyFile({ vaultId: sb.vaultId, id, from: sb.gen, salt: ring("B").gens[sb.gen]!, sign: out.priv }, bId, sb.pins[bId]!.pub);
  await writeChunk(g, "intruder", 1, out.priv, [{ kind: "gen", id, v: { c: 1, d: "intruder" }, data: { from: sb.gen, members: { [bId]: sb.pins[bId], intruder: { sig: out.pub.toString("base64"), pub: newIdentity().pub.toString("base64") } } } }]);
  await B.scan();
  expect((await state("B")).gen).toBe(`1-${aId}`);
  await together(["A", A], ["B", B]);
});

it("a generation a member opened from another one than ours is neither entered nor a sign of being left out", async () => {
  const { A, aId, B, C, cId } = await three();
  const id = await forge("C", [aId, cId, (await state("B")).deviceId], "1-elsewhere");
  await B.scan();
  expect((await state("B")).gen).toBe(`1-${aId}`);
  expect(id).toBe(`2-${cId}`);
  await together(["A", A], ["B", B], ["C", C]);
});

it("among generations opened at once: two that leave out each other's creator stop everything, one whose creator another leaves out is never taken, else the lowest creator id", () => {
  const g = (creator: string, ...members: string[]) => ({ creator, members: Object.fromEntries([creator, ...members].map((m) => [m, { sig: "", pub: "" }])) });
  const a = g("a", "b", "z"), c = g("c", "b", "z"), z = g("z", "a", "b", "c"), b = g("b", "a", "c", "z");
  expect(pick([a, c])).toBe("conflict");
  // A third one that keeps both does not hide the conflict.
  expect(pick([z, a, c])).toBe("conflict");
  expect(pick([z, a])).toBe(a);
  expect(pick([z, b])).toBe(b);
  expect(pick([z])).toBe(z);
  // "d" leaves "a" out, "a" keeps "d": a's loses though its id is lower.
  const d = g("d", "b"), a2 = g("a", "b", "d");
  expect(pick([a2, d])).toBe(d);
});

it("a removed device's competing generation that leaves its remover out is a conflict: nothing is written, nothing removed, even after a restart", async () => {
  // Whether the device sees both at once, or the removed one's first.
  for (const first of ["both", "C"] as const) {
    await h.fresh();
    const { A, aId, B, bId, cId } = await three();
    expect(await A.remove(cId)).toBe("ok");
    const release = first === "C" ? await hold(`2-${aId}`) : null;
    const gc = await forge("C", [bId, cId]);
    await B.scan();
    if (release) {
      // Before it learns the removal, the device follows the member it still trusts.
      expect((await state("B")).gen).toBe(gc);
      await release();
      await B.scan();
    }
    // With its folder: the pane's « Rejumeler cet appareil » joins there.
    expect(B.status()).toEqual({ kind: "error", message: "Conflit entre appareils retirés : rejumelez cet appareil", folder: h.folder, conflict: true });
    const at = (await state("B")).gen;
    await writesNothing(at, bId, async () => {
      await B.put([setting("secret", 42)]);
      expect(B.status().kind).toBe("error");
      expect(await B.remove(cId)).toBe("refused");
      await B.scan();
      B.stop();
      const B2 = engine("B");
      await B2.start(); B2.stop();
      expect(B2.status().kind).toBe("error");
      await B2.put([setting("secret", 43)]);
      await B2.scan();
      expect(B2.status().kind).toBe("error");
    });
    expect((await state("B")).gen).toBe(at);
    expect((await state("B")).pending).toHaveLength(1);
  }
});

it("a removed device's competing generation that keeps its remover in loses, whichever id sorts first: no device that has seen the removal writes with its key", async () => {
  for (const [first, leads] of [["both", "abc"], ["C", "abc"], ["both", "cba"], ["C", "cba"]] as const) {
    await h.fresh();
    const { A, aId, B, bId, cId } = await three(leads);
    // Planted before the removal, or after: the same files.
    const gc = await forge("C", [aId, bId, cId]);
    const release = first === "C" ? null : await hold(gc);
    if (first === "C") {
      await B.scan();
      expect((await state("B")).gen).toBe(gc);
      await B.put([setting("early")]);
    }
    expect(await A.remove(cId)).toBe("ok");
    await release?.();
    for (let r = 0; r < 2; r++) { await B.scan(); await A.scan(); }
    expect(await together(["A", A], ["B", B])).toBe(`2-${aId}`);
    expect(ring("B").gens[`2-${aId}`]).not.toBe(EVIL.toString("base64"));
    if (first === "C") expect(ids("A")).toContain("early");
    await writesNothing(gc, bId, async () => { await B.put([setting("secret")]); await B.scan(); });
    expect(await listed(B, cId)).toBe(false);
  }
});

it("a puppet the removed device vouched for in the old generation is no member of the new one, and its generation is a conflict or loses", async () => {
  for (const mutual of [true, false]) {
    await h.fresh();
    const { A, aId, B, bId, cId } = await three();
    expect(await A.remove(cId)).toBe("ok");
    const release = await hold(`2-${aId}`);
    // C, removed, vouches for P (whose keys it holds) and tombstones A, in the generation B is still on.
    const p = { sig: newSigner(), id: newIdentity() }, pin = { sig: p.sig.pub.toString("base64"), pub: p.id.pub.toString("base64") };
    await writeChunk(await gen("C"), cId, (await chunksOf(`1-${aId}`, cId)).length + 1, signer("C"), [
      { kind: "device", id: "P", v: { c: 1e9, d: cId }, data: { name: "P", platform: "linux", ...pin, joined: "pairing", by: cId } },
      { kind: "device", id: aId, v: { c: 1e9, d: cId }, del: true },
    ]);
    await B.scan();
    // Inside a generation nobody is removed; the puppet is one more member of the old one, as any device C approved would be.
    expect(await listed(B, aId)).toBe(true);
    // P opens a generation for B, with or without A.
    const sb = await state("B"), id = "2-P";
    const g: Gen = { dir: join(h.vault, "gens", id), vaultId: sb.vaultId, id, key: EVIL };
    await keyFile({ vaultId: sb.vaultId, id, from: sb.gen, salt: ring("C").gens[sb.gen]!, sign: p.sig.priv }, bId, sb.pins[bId]!.pub);
    await writeChunk(g, "P", 1, p.sig.priv, [{ kind: "gen", id, v: { c: 1, d: "P" }, data: { from: sb.gen, members: { [bId]: sb.pins[bId], P: pin, ...(mutual ? {} : { [aId]: sb.pins[aId] }) } } }]);
    await release();
    await B.scan();
    if (mutual) {
      expect(B.status()).toMatchObject({ kind: "error", message: expect.stringContaining("Conflit") });
      expect((await state("B")).gen).toBe(`1-${aId}`);
    } else {
      expect(await together(["A", A], ["B", B])).toBe(`2-${aId}`);
      expect(await listed(B, "P")).toBe(false);
      expect(await listed(B, cId)).toBe(false);
    }
  }
});

it("a tombstone a removed device writes for a third device does not hide that device from one that reads it first", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const B = await pair(A, "B"), C = await pair(A, "C"), D = await pair(A, "D");
  for (let r = 0; r < 2; r++) for (const s of [B.s, C.s, D.s, A]) await s.scan();
  const aId = await h.selfId(A);
  expect(await A.remove(C.id)).toBe("ok");
  await B.s.scan();
  const release = await hold(`2-${aId}`);
  await writeChunk(await gen("C"), C.id, (await chunksOf(`1-${aId}`, C.id)).length + 1, signer("C"), [{ kind: "device", id: B.id, v: { c: 1e9, d: C.id }, del: true }]);
  await D.s.scan();
  expect(await listed(D.s, B.id)).toBe(true);
  await release();
  await D.s.scan();
  expect(await listed(D.s, B.id)).toBe(true);
  expect(await listed(D.s, C.id)).toBe(false);
  await together(["A", A], ["B", B.s], ["D", D.s]);
});

it("a removal holds against a device record with a higher version, forged or an honest rename: no later generation gives that device a key", async () => {
  const { A, aId, B, C, cId } = await three();
  for (let i = 0; i < 5; i++) await C.put([setting(`c${i}`, i)]);
  await C.put([{ kind: "device", id: cId, data: { name: "C renamed" } }]);
  const self = (await state("C")).known[`device/${cId}`]!.data;
  await writeChunk(await gen("C"), cId, (await chunksOf(`1-${aId}`, cId)).length + 1, signer("C"), [{ kind: "device", id: cId, v: { c: 1e9, d: cId }, data: { ...self, name: "C2" } }]);
  await B.scan();
  expect((await B.devices()).find((d) => d.id === cId)?.name).toBe("C2");
  expect(await A.remove(cId)).toBe("ok");
  for (let r = 0; r < 2; r++) { await B.scan(); await A.scan(); }
  expect(await listed(B, cId)).toBe(false);
  expect(await listed(A, cId)).toBe(false);
  expect(await B.remove(aId)).toBe("ok");
  expect(await readdir(join(h.vault, "gens", (await state("B")).gen, "keys"))).toHaveLength(1);
});

it("old history a removed device rewrites does not reach a device paired after the removal", async () => {
  const { A, aId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  const g1 = await gen("C"), prev = (await state("C")).known[`device/${cId}`]!.data;
  for (let seq = 1; seq <= (await chunksOf(g1.id, aId)).length; seq++) {
    await writeChunk(g1, aId, seq, signer("C"), [{ kind: "device", id: cId, v: { c: 1e9, d: aId }, data: prev }, { kind: "setting", id: "injected", v: { c: 1e9, d: aId }, data: 1 }]);
  }
  const D = await pair(A, "D");
  await D.s.scan();
  expect(await listed(D.s, cId)).toBe(false);
  expect(ids("D")).not.toContain("injected");
  expect((await state("D")).gen).toBe(`2-${aId}`);
});

it("a device paired while its approver's vouch is more than an hour late shows waiting, never on", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const A = engine("A");
  await A.enable(h.folder);
  const J = engine("J");
  const st = await J.join(h.folder);
  if (st.kind !== "joining") throw new Error(st.kind);
  const id = await h.requestId();
  expect(await A.approve(id, st.code)).toBe("ok");
  await J.start();
  await expect.poll(() => J.status().kind, { timeout: 10_000 }).toBe("waiting");
  J.stop();
  vi.setSystemTime(Date.now() + 61 * 60_000);
  for (let r = 0; r < 2; r++) { await A.scan(); await J.scan(); }
  expect(J.status()).toEqual({ kind: "waiting", folder: h.folder });
  expect(await listed(A, id)).toBe(false);
  // A waiting device cannot remove anyone.
  expect(await J.remove(await h.selfId(A))).toBe("refused");
});

/** A, then B, C, D and E paired through it; `leads`: the first character of A's and B's ids. */
const five = async (leads: string) => {
  const A = engine("A");
  h.lead = leads[0]!;
  await A.enable(h.folder);
  const B = await pair(A, "B", { lead: leads[1] }), C = await pair(A, "C", { lead: "c" }), D = await pair(A, "D", { lead: "d" }), E = await pair(A, "E", { lead: "e" });
  h.lead = "";
  for (const s of [B.s, C.s, D.s, E.s, A, B.s]) await s.scan();
  return { A, aId: await h.selfId(A), B, C, D, E };
};

it("a later removal by a lagging device whose id sorts first does not bring the first removed device back: who leaves the generation that lost removes it again before writing", async () => {
  const { A, B, C, D, E } = await five("ba");
  expect(await A.remove(C.id)).toBe("ok");
  await E.s.scan();
  await E.s.put([setting("after-1")]);
  // B has not scanned since: it removes D from the generation C is still in, and its id wins.
  expect(await B.s.remove(D.id)).toBe("ok");
  await E.s.scan();
  await E.s.put([setting("after-2")]);
  expect(await chunksOf(`2-${B.id}`, E.id)).toEqual([]);
  // A comes back: three generations opened at that level in all, one taken by all.
  for (let r = 0; r < 3; r++) for (const s of [A, B.s, E.s]) await s.scan();
  const g = await together(["A", A], ["B", B.s], ["E", E.s]);
  expect((await E.s.devices()).map((d) => d.name).sort()).toEqual(["A", "B", "E"]);
  for (let r = 0; r < 3; r++) for (const s of [C.s, D.s]) await s.scan();
  expect(ids("C").filter((x) => x.startsWith("after") || x.startsWith("talk"))).toEqual([]);
  expect(ids("D")).not.toContain("after-2");
  for (const name of ["C", "D"]) expect(ring(name).gens[g]).toBeUndefined();
});

it("a removed device whose id sorts first leads a device away on a chain that keeps its remover in: the device holds, writing nothing, once the remover's generation shows no key file for the chain's creator", async () => {
  const { A, aId, B, bId, cId } = await three("cba");
  expect(await A.remove(cId)).toBe("ok");
  const release = await hold(`2-${aId}`);
  const g2 = await forge("C", [aId, bId, cId]), g3 = await forge("C", [aId, bId, cId], undefined, g2);
  await B.scan();
  expect((await state("B")).gen).toBe(g3);
  expect(B.status().kind).toBe("on");
  await release();
  await writesNothing(g3, bId, async () => {
    await B.scan();
    expect(B.status()).toEqual({ kind: "waiting", folder: h.folder });
    await B.put([setting("secret")]);
    await B.scan();
    expect(await B.remove(aId)).toBe("refused");
    // Not saved: the key file may only be late. A restart holds from its first moment.
    expect((await state("B")).conflict).toBeUndefined();
    B.stop();
    const B2 = engine("B"), started = B2.start();
    await B2.put([setting("more")]);
    await started; B2.stop();
    expect(B2.status().kind).toBe("waiting");
  });
});

it("an honest generation that lost on its id and arrives two levels late stalls nobody: it holds a key file for the winner's creator", async () => {
  const { A, B, C, D, E } = await five("ab");
  expect(await A.remove(C.id)).toBe("ok");
  expect(await B.s.remove(D.id)).toBe("ok");
  const release = await hold(`2-${B.id}`);
  for (let r = 0; r < 2; r++) for (const s of [B.s, E.s, A]) await s.scan();
  expect(Number((await state("E")).gen.split("-")[0])).toBe(3);
  await release();
  for (let r = 0; r < 2; r++) for (const s of [B.s, E.s, A]) await s.scan();
  const g = await together(["A", A], ["B", B.s], ["E", E.s]);
  expect((await E.s.devices()).map((d) => d.name).sort()).toEqual(["A", "B", "E"]);
  for (const name of ["C", "D"]) expect(ring(name).gens[g]).toBeUndefined();
});

it("a device left out of the next generation writes nothing where the removed one reads, enabled again or restarted; paired again it is a new device, and its waiting changes go out", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  await rm(join(h.vault, "gens", `2-${aId}`, "keys", `${bId}.key`));
  await writesNothing(`1-${aId}`, bId, async () => {
    await B.scan();
    expect(B.status().kind).toBe("pairing-needed");
    await B.put([setting("secret")]);
    expect((await B.enable(h.folder)).kind).toBe("pairing-needed");
    B.stop();
    // A change that arrives while the restarted host loads waits too.
    const B2 = engine("B"), started = B2.start();
    await B2.put([setting("resent")], { ifAbsent: true });
    await started; B2.stop();
    expect(B2.status().kind).toBe("pairing-needed");
    const again = await pair(A, "B");
    expect(again.id).not.toBe(bId);
    await together(["A", A], ["B", again.s]);
    expect(ids("A")).toEqual(expect.arrayContaining(["secret", "resent"]));
  });
});

it("a device left out whose keychain refuses the new key on pairing again keeps its old state and waiting changes, and pairs again later", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  await rm(join(h.vault, "gens", `2-${aId}`, "keys", `${bId}.key`));
  await B.scan();
  expect(B.status().kind).toBe("pairing-needed");
  await B.put([setting("secret")]);
  B.stop();
  const store = h.stores.B!, write = store.write;
  store.write = () => Promise.reject(new Error("Écriture au trousseau impossible"));
  const J = engine("B", { store }), st = await J.join(h.folder);
  if (st.kind !== "joining") throw new Error(st.kind);
  const id = await h.requestId();
  expect(await A.approve(id, st.code)).toBe("ok");
  await J.start();
  await expect.poll(() => J.status().kind, { timeout: 10_000 }).toBe("error");
  J.stop();
  expect(await A.requests()).toEqual([]);
  // The state as it was before the join: the same device id, its change still waiting.
  const kept = await state("B");
  expect(kept.deviceId).toBe(bId);
  expect(kept.pending).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "setting", id: "secret" })]));
  store.write = write;
  const B2 = engine("B", { store });
  await B2.start(); B2.stop();
  expect(B2.status().kind).toBe("pairing-needed");
  const again = await pair(A, "B");
  await together(["A", A], ["B", again.s]);
  expect(ids("A")).toContain("secret");
});

it("a device in conflict that is paired again joins as a new device", async () => {
  const { A, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  await forge("C", [bId, cId]);
  await B.scan();
  expect(B.status().kind).toBe("error");
  await B.put([setting("kept")]);
  B.stop();
  const again = await pair(A, "B");
  expect(again.id).not.toBe(bId);
  await together(["A", A], ["B", again.s]);
  expect(ids("A")).toContain("kept");
});

it("a vouch still waiting when its voucher enters a generation is dropped: the joiner, with no key there, is no member of it", async () => {
  const { A, aId, B, cId } = await three();
  const J = engine("J"), st = await J.join(h.folder);
  if (st.kind !== "joining") throw new Error(st.kind);
  const id = await h.requestId();
  expect(await A.approve(id, st.code)).toBe("ok");
  await J.start();
  await expect.poll(() => J.status().kind, { timeout: 10_000 }).toBe("waiting");
  J.stop();
  // A reads the joiner's chunk and cannot write its vouch.
  const dir = join(h.vault, "gens", `1-${aId}`, "devices", aId);
  await chmod(dir, 0o500);
  try { await expect(A.scan()).rejects.toThrow(/EACCES/); } finally { await chmod(dir, 0o700); }
  expect((await state("A")).pending).toMatchObject([{ kind: "device", id }]);
  expect(await B.remove(cId)).toBe("ok");
  for (let r = 0; r < 2; r++) for (const s of [A, B]) await s.scan();
  await together(["A", A], ["B", B]);
  for (const name of ["A", "B"]) expect((await state(name)).pins[id]).toBeUndefined();
  expect(await listed(B, id)).toBe(false);
});

it("a device whose key file for the next generation opens before the snapshot is all there waits, writing nothing, then enters", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  const dir = join(h.vault, "gens", `2-${aId}`, "devices"), away = join(h.root, "late");
  await rename(dir, away);
  await writesNothing(`1-${aId}`, bId, async () => {
    await B.scan();
    expect(B.status()).toEqual({ kind: "waiting", folder: h.folder });
    await B.put([setting("held")]);
  });
  await rename(away, dir);
  await B.scan();
  await together(["A", A], ["B", B]);
  expect(ids("A")).toContain("held");
});

it("an honest device back late on the generation that lost does not open one of its own beside the others' to redo a removal: it follows theirs, and stalls nobody", async () => {
  // E was removed meanwhile, then not removed but sorting before A, with a third removal in between.
  for (const [leads, drop] of [["ba", "E"], ["fa", "B"]] as const) {
    await h.fresh();
    const { A, B, C, D, E } = await five(leads);
    expect(await A.remove(C.id)).toBe("ok");
    await E.s.scan();
    // E goes away. B, lagging, removes D: its generation wins, A removes C again from there.
    expect(await B.s.remove(D.id)).toBe("ok");
    for (let r = 0; r < 3; r++) for (const s of [A, B.s]) await s.scan();
    expect(await A.remove(drop === "E" ? E.id : B.id)).toBe("ok");
    for (let r = 0; r < 3; r++) for (const s of [A, B.s]) await s.scan();
    for (let r = 0; r < 3; r++) for (const s of [E.s, A, B.s]) await s.scan();
    expect((await readdir(join(h.vault, "gens"))).filter((g) => g.endsWith(E.id))).toEqual([]);
    expect(A.status().kind).toBe("on");
    if (drop === "E") {
      expect(E.s.status().kind).toBe("pairing-needed");
      await together(["A", A], ["B", B.s]);
    } else await together(["A", A], ["E", E.s]);
    expect(ids("C").filter((x) => x.startsWith("talk"))).toEqual([]);
  }
});

it("changes put while a device pairs again, before and after it asked, go out once it has joined", async () => {
  const { A, aId, B, bId, cId } = await three();
  expect(await A.remove(cId)).toBe("ok");
  await rm(join(h.vault, "gens", `2-${aId}`, "keys", `${bId}.key`));
  await B.scan();
  await B.put([setting("before-join")]);
  const st = await B.join(h.folder);
  if (st.kind !== "joining") throw new Error(st.kind);
  await B.put([setting("during-join")]);
  expect(await A.approve(await h.requestId(), st.code)).toBe("ok");
  await B.start();
  await expect.poll(async () => { await A.scan(); return B.status().kind; }, { timeout: 15_000 }).toBe("on");
  B.stop();
  await together(["A", A], ["B", B]);
  expect(ids("A")).toEqual(expect.arrayContaining(["before-join", "during-join"]));
});

it("join() on a device below the vault's minimum version says so and asks nothing", async () => {
  const { B } = await h.two();
  const file = join(h.vault, "vault.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), minWriter: "9.0.0" }));
  expect((await B.join(h.folder)).kind).toBe("update-needed");
  expect((await h.files(join(h.vault, "devices"))).filter((f) => f.endsWith("join.json"))).toEqual([]);
});

it("a device held by a fork it cannot weigh can pair again", async () => {
  const { A, aId, B, bId, cId } = await three("cba");
  expect(await A.remove(cId)).toBe("ok");
  const release = await hold(`2-${aId}`);
  const g2 = await forge("C", [aId, bId, cId]);
  await forge("C", [aId, bId, cId], undefined, g2);
  await B.scan();
  await release();
  await B.scan();
  expect(B.status().kind).toBe("waiting");
  expect((await B.join(h.folder)).kind).toBe("joining");
});

// 8.5 s alone (several generations, each with its key files and snapshots): the default 15 s timed out under load.
it("a removed device that answers the generation that won with a chain of its own keeping everyone does not put off its removal: the redo is opened beside its chain, never after it", { timeout: 60_000 }, async () => {
  // A chain one pass can follow to its end, then one longer than a pass follows, kept ahead.
  for (const length of [4, 70]) {
    await h.fresh();
    const { A, aId, B, C, D, E } = await five("ba");
    expect(await A.remove(C.id)).toBe("ok");
    // B, lagging, removes D: its generation wins, and C is still a member there.
    expect(await B.s.remove(D.id)).toBe("ok");
    await C.s.scan();
    expect((await state("C")).gen).toBe(`2-${B.id}`);
    const members = [aId, B.id, C.id, E.id];
    let tip = await forge("C", members);
    const grow = async () => { for (let i = 1; i < length; i++) tip = await forge("C", members, undefined, tip); };
    await grow();
    for (let r = 0; r < 2; r++) {
      await A.scan();
      await A.put([setting(`secret-${r}`)]);
      const a = await state("A");
      expect(a.gen).toBe(`3-${aId}`);
      expect(a.pins[C.id]).toBeUndefined();
      await grow();
    }
    for (let r = 0; r < 3; r++) await C.s.scan().catch(() => {});
    expect(ids("C").filter((x) => x.startsWith("secret"))).toEqual([]);
  }
});
