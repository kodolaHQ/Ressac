import { hkdfSync, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
// First: its mock of randomUUID must be in place before the engine loads.
import { harness, newStore } from "./harness.ts";
import type { Sync } from "../../host/sync/engine.ts";
import { fromWords, toWords } from "../../host/sync/bip39.ts";
import { vouchProof } from "../../host/sync/code.ts";
import { writeChunk, writeDurable } from "../../host/sync/log.ts";
import { fingerprint, identityFromSeed, newIdentity, newSigner, signFile, wrap } from "../../host/sync/wrap.ts";

const h = harness("ressac-recovery-");
const { engine, pair, two, three, state, gen, ids } = h;

const setting = (id: string, data: unknown = 1) => ({ kind: "setting", id, data });
const device = async (s: Sync, id: string) => (await s.devices()).find((d) => d.id === id);
const hk = (secret: Buffer, info: string) => Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), info, 32));
/** The recovery member a set of words stands for: its key file's name, its public key and the salt only the words and the members hold. */
const member = (words: string[]) => {
  const e = fromWords(words)!, pub = identityFromSeed(hk(e, "ressac-recovery-x25519")).pub;
  return { file: `recovery-${fingerprint(pub)}.key`, pub, salt: hk(e, "ressac-recovery-salt") };
};
const recoveryOf = (name: string) => (h.ring(name) as unknown as { recovery?: { pub: string; salt: string } }).recovery;
const keysOf = async (g: string) => (await readdir(join(h.vault, "gens", g, "keys"))).sort();
/** A creator with a recovery key and one setting written before it. */
const withWords = async () => {
  const A = engine("A");
  await A.enable(h.folder);
  await A.put([setting("s1")]);
  expect(A.status()).toEqual({ kind: "on", folder: h.folder });
  const words = await A.createRecovery();
  // The pane offers new words in place of a first key, and after a removal.
  expect(A.status()).toEqual({ kind: "on", folder: h.folder, recovery: true });
  return { A, aId: await h.selfId(A), words };
};
/** Make every chunk device `id` wrote look `days` old: it has been silent that long. */
const age = async (id: string, days: number) => {
  const old = new Date(Date.now() - days * 86_400_000);
  for (const f of (await h.files(h.vault)).filter((x) => x.includes(`/devices/${id}/`) && x.endsWith(".chunk"))) await utimes(f, old, old);
};
/** A new device coming in with the words. */
const recovered = async (name: string, words: string[]) => {
  const s = engine(name), st = await s.recover(h.folder, words);
  return { s, st, id: st === "bad-words" ? "" : (await state(name)).deviceId };
};

it("the words open the vault on a new device: it reads the data, is listed as an unconfirmed recovery, and the others read it", async () => {
  const { A, aId, words } = await withWords();
  expect(words).toHaveLength(24);
  expect(fromWords(words)).not.toBeNull();
  // Creating the key opened a generation whose key is wrapped to the recovery member.
  const g = (await state("A")).gen, m = member(words);
  expect(g).toBe(`2-${aId}`);
  expect(await keysOf(g)).toEqual([`${aId}.key`, m.file].sort());
  expect(recoveryOf("A")).toEqual({ pub: m.pub.toString("base64"), salt: m.salt.toString("base64") });
  // Neither the words' secret nor the member's public key is in the folder in the clear.
  for (const f of await h.files(h.vault)) {
    const b = await readFile(f);
    for (const secret of [m.salt, m.pub]) expect(b.includes(secret) || b.includes(secret.toString("base64"))).toBe(false);
  }

  const R = await recovered("R", words);
  expect(R.st).toEqual({ kind: "on", folder: h.folder });
  expect(ids("R")).toContain("s1");
  expect(await device(R.s, R.id)).toMatchObject({ self: true, joined: "recovery", confirmed: false, name: "R" });
  expect((await R.s.devices()).map((d) => d.name).sort()).toEqual(["A", "R"]);

  await R.s.put([setting("fromR")]);
  await A.scan();
  expect(await device(A, R.id)).toMatchObject({ self: false, joined: "recovery", confirmed: false });
  expect(ids("A")).toContain("fromR");
  await A.put([setting("fromA")]);
  await R.s.scan();
  expect(ids("R")).toContain("fromA");
  expect(h.stores.R!.v!.length).toBeLessThan(3800);
});

it("wrong words give bad-words and write nothing", async () => {
  const { words } = await withWords();
  const before = (await h.files(h.root)).sort();
  for (const w of [words.slice(1), words.with(0, "notaword"), [words[1]!, words[0]!, ...words.slice(2)], toWords(randomBytes(32))]) {
    const R = await recovered("R", w);
    expect(R.st).toBe("bad-words");
    expect(R.s.status()).toEqual({ kind: "off" });
  }
  expect((await h.files(h.root)).sort()).toEqual(before);
  expect(h.stores.R!.v).toBeNull();
});

it("the cloud alone cannot plant a vault for a recovering device: without the words' secret its key file opens nothing", async () => {
  const { A, aId, words } = await withWords();
  const s = await state("A"), m = member(words);
  // The cloud knows the file names, and here even the member's public key; it makes a later generation of its own.
  const evil = { id: "e".repeat(8), signer: newSigner(), identity: newIdentity(), key: Buffer.alloc(32, 7) };
  const pin = { pub: evil.identity.pub.toString("base64"), sig: evil.signer.pub.toString("base64") };
  const plant = async (id: string, from: string, salt?: Buffer) => {
    const info = `ressac-gen/${s.vaultId}/${id}/${m.file.slice(0, -4)}`;
    await writeDurable(join(h.vault, "gens", id, "keys", m.file), signFile(evil.signer.priv, `${info}/from/${from}`, wrap(m.pub, evil.key, info, salt)));
    await writeChunk({ dir: join(h.vault, "gens", id), vaultId: s.vaultId, id, key: evil.key }, evil.id, 1, evil.signer.priv,
      [{ kind: "setting", id: "planted", v: { c: 1, d: evil.id }, data: 1 }, { kind: "gen", id, v: { c: 1, d: evil.id }, data: { from, members: { [evil.id]: pin } } }]);
  };
  await plant(`3-${evil.id}`, s.gen);
  await plant(`4-${evil.id}`, `3-${evil.id}`, randomBytes(32));
  await plant(`5-${evil.id}`, `4-${evil.id}`, Buffer.alloc(32));
  // A real key file copied into another generation does not open there either.
  await writeDurable(join(h.vault, "gens", `6-${aId}`, "keys", m.file), await readFile(join(h.vault, "gens", s.gen, "keys", m.file)));

  const R = await recovered("R", words);
  expect(R.st).toEqual({ kind: "on", folder: h.folder });
  expect((await state("R")).gen).toBe(s.gen);
  expect(ids("R")).toEqual(["s1"]);
  expect((await R.s.devices()).map((d) => d.name).sort()).toEqual(["A", "R"]);
  await A.scan();
  expect(A.status().kind).toBe("on");

  // With only planted generations in a vault, the words open nothing.
  await h.fresh();
  const B = engine("B");
  await B.enable(h.folder);
  const sb = await state("B");
  s.vaultId = sb.vaultId;
  await plant(`2-${evil.id}`, sb.gen);
  expect((await recovered("R2", words)).st).toBe("bad-words");
});

it("a device that says it came in with the words is ignored without the proof only the words give", async () => {
  const { A, words } = await withWords();
  const g = await gen("A"), m = member(words);
  // Someone holding the generation's key (a patched device, a leak) but not the words' secret.
  const fake = async (id: string, proof?: string) => {
    const signer = newSigner(), pin = { pub: newIdentity().pub.toString("base64"), sig: signer.pub.toString("base64") };
    const p = proof === "wrong-key" ? vouchProof(hk(Buffer.alloc(32, 1), "ressac-recovery-vouch"), id, pin.pub, pin.sig).toString("base64")
      // The right key, another device's keys: a proof copied from a real recovered device.
      : proof === "copied" ? vouchProof(hk(m.salt, "ressac-recovery-vouch"), "other", pin.pub, pin.sig).toString("base64") : proof;
    await writeChunk(g, id, 1, signer.priv, [
      { kind: "device", id, v: { c: 1e6, d: id }, data: { name: id, platform: "linux", ...pin, joined: "recovery", ...(p ? { proof: p } : {}) } },
      { kind: "setting", id: `from-${id}`, v: { c: 1e6, d: id }, data: 1 },
    ]);
  };
  await fake("x1");
  await fake("x2", "wrong-key");
  await fake("x3", "copied");
  await fake("x4", "AAAA");
  for (let i = 0; i < 2; i++) await A.scan();
  expect((await A.devices()).map((d) => d.name)).toEqual(["A"]);
  expect(ids("A").filter((x) => x.startsWith("from-"))).toEqual([]);
  expect(Object.keys((await state("A")).pins)).toHaveLength(1);
});

it("after two removals, the words reach the newest generation and all the data", async () => {
  const { A, aId, B, bId, C, cId } = await three();
  await A.put([setting("fromA")]);
  await C.put([setting("fromC")]);
  const words = await A.createRecovery();
  for (let r = 0; r < 2; r++) for (const s of [A, B, C]) await s.scan();
  // Every member holds what it takes to wrap the next generation to the recovery member.
  expect(recoveryOf("B")).toEqual(recoveryOf("A"));
  expect(await A.remove(cId)).toBe("ok");
  await A.put([setting("fromA2")]);
  for (let r = 0; r < 2; r++) { await B.scan(); await A.scan(); }
  expect(await B.remove(aId)).toBe("ok");
  await B.put([setting("fromB")]);
  const tip = (await state("B")).gen;
  expect(tip).toBe(`4-${bId}`);
  expect(await keysOf(tip)).toEqual([`${bId}.key`, member(words).file].sort());
  expect(h.stores.B!.v!.length).toBeLessThan(3800);

  const R = await recovered("R", words);
  expect(R.st).toEqual({ kind: "on", folder: h.folder });
  expect((await state("R")).gen).toBe(tip);
  expect(ids("R").sort()).toEqual(["fromA", "fromA2", "fromB", "fromC"]);
  expect((await R.s.devices()).map((d) => d.name).sort()).toEqual(["B", "R"]);
  // Once B has confirmed it, it moves with the vault like any member: B takes it into the next generation.
  await B.scan();
  expect(await B.confirm(R.id)).toBe("ok");
  const J = await pair(B, "J");
  expect(await B.remove(J.id)).toBe("ok");
  await B.put([setting("later")]);
  await R.s.scan();
  expect((await state("R")).gen).toBe(`5-${bId}`);
  expect(ids("R")).toContain("later");
  await R.s.put([setting("fromR")]);
  await B.scan();
  expect(ids("B")).toContain("fromR");
});

it("a device paired after the key was made carries it into the generations it opens", async () => {
  const { A, aId, words } = await withWords();
  const J = await pair(A, "J");
  expect(recoveryOf("J")).toEqual(recoveryOf("A"));
  expect(await J.s.remove(aId)).toBe("ok");
  await J.s.put([setting("fromJ")]);
  const R = await recovered("R", words);
  expect((await state("R")).gen).toBe(`3-${J.id}`);
  expect(ids("R").sort()).toEqual(["fromJ", "s1"]);
});

it("new words replace the old ones: the old words open nothing written after", async () => {
  const { A, aId, words: old } = await withWords();
  await A.put([setting("before")]);
  const words = await A.regenerateRecovery();
  expect(words).not.toEqual(old);
  await A.put([setting("after")]);
  expect((await state("A")).gen).toBe(`3-${aId}`);
  // The new generation has a key file for the new recovery member only.
  expect(await keysOf(`3-${aId}`)).toEqual([`${aId}.key`, member(words).file].sort());

  const O = await recovered("O", old);
  expect(O.st).not.toBe("bad-words");
  expect((await state("O")).gen).toBe(`2-${aId}`);
  expect(ids("O").sort()).toEqual(["before", "s1"]);
  for (let i = 0; i < 2; i++) { await O.s.scan(); await A.scan(); }
  expect(ids("O")).not.toContain("after");
  // It is told the vault moved on without it, and A never takes it for a member.
  expect(O.s.status().kind).toBe("pairing-needed");
  expect((await A.devices()).map((d) => d.name)).toEqual(["A"]);

  const N = await recovered("N", words);
  expect(N.st).toEqual({ kind: "on", folder: h.folder });
  expect(ids("N").sort()).toEqual(["after", "before", "s1"]);
  // A proof made with the old words' secret no longer makes a member.
  await A.scan();
  expect((await A.devices()).map((d) => d.name).sort()).toEqual(["A", "N"]);
});

it("an unconfirmed recovered device removes nobody until the others have been silent for 7 days", async () => {
  const { A, aId, words } = await withWords();
  const R = await recovered("R", words);
  await A.scan();
  expect(await R.s.remove(aId)).toBe("refused");
  expect((await state("R")).gen).toBe(`2-${aId}`);
  await age(aId, 6);
  expect(await R.s.remove(aId)).toBe("refused");
  // Nor does it replace the words, or pass for a device of another kind once its own record is gone from its state.
  await expect(R.s.regenerateRecovery()).rejects.toThrow(/confirm/);
  const st = await state("R"), { [`device/${R.id}`]: _own, ...rest } = st.known;
  await writeFile(h.stateFile("R"), JSON.stringify({ ...st, known: rest }));
  R.s = engine("R");
  await R.s.start(); R.s.stop();
  expect(await R.s.remove(aId)).toBe("refused");
  await expect(R.s.createRecovery()).rejects.toThrow(/confirm/);
  await writeFile(h.stateFile("R"), JSON.stringify(st));
  R.s = engine("R");
  await R.s.start(); R.s.stop();
  expect((await state("R")).gen).toBe(`2-${aId}`);
  await age(aId, 8);
  expect(await R.s.regenerateRecovery()).toHaveLength(24);
  expect((await state("R")).gen).toBe(`3-${R.id}`);
  await A.scan();
  await age(aId, 8);
  expect(await R.s.remove(aId)).toBe("ok");
  expect((await state("R")).gen).toBe(`4-${R.id}`);
  expect((await R.s.devices()).map((d) => d.name)).toEqual(["R"]);
});

it("a device that only reads says it is alive once a day, so stolen words never find a running device silent", async () => {
  const { A, aId, words } = await withWords();
  const R = await recovered("R", words);
  await A.scan();
  const seq = (await state("A")).seq;
  await A.scan();
  expect((await state("A")).seq).toBe(seq);
  // A week of polls with nothing to write: without the heartbeat its files would say it is gone.
  await age(aId, 8);
  await A.scan();
  expect((await state("A")).seq).toBe(seq + 1);
  await A.scan();
  expect((await state("A")).seq).toBe(seq + 1);
  expect(await R.s.remove(aId)).toBe("refused");
  await expect(R.s.regenerateRecovery()).rejects.toThrow(/confirm/);
});

it("a chunk planted past a device's last one, with an old date, neither makes it write at every poll nor hides it from stolen words", async () => {
  const { A, aId, words } = await withWords();
  const R = await recovered("R", words);
  await A.scan();
  const gen = (await state("A")).gen, seq = (await state("A")).seq;
  // Highest name in A's own folder, dated a year back: what a folder writer can drop there.
  const planted = join(h.vault, "gens", gen, "devices", aId, "99999999.chunk"), old = new Date(Date.now() - 365 * 86_400_000);
  await writeFile(planted, "x");
  await utimes(planted, old, old);
  await A.scan();
  await A.scan();
  expect((await state("A")).seq).toBe(seq);
  // A still wrote today: the words cannot push it out.
  expect(await R.s.remove(aId)).toBe("refused");
});

it("an unconfirmed recovered device approves nobody while another device writes: stolen words bring in no second device", async () => {
  const { A, words } = await withWords();
  const R = await recovered("R", words);
  await A.scan();
  const J = engine("J"), st = await J.join(h.folder);
  if (st.kind !== "joining") throw new Error(st.kind);
  const jId = await h.requestId();
  expect(await R.s.approve(jId, st.code)).toBe("unknown");
  expect(await h.files(join(h.vault, "devices", R.id))).toEqual([]);
  expect(await A.confirm(R.id)).toBe("ok");
  await R.s.scan();
  expect(await R.s.approve(jId, st.code)).toBe("ok");
});

it("a device approved by an unconfirmed recovered device is no member for the others: it confirms nobody and gets no later key", async () => {
  const { A, aId, words } = await withWords();
  const R = await recovered("R", words);
  await A.scan();
  // The owner silent for 8 days: the recovered device may approve, as it may remove. (A patched one approves at any time.)
  await age(aId, 8);
  const J = await pair(R.s, "J");
  await A.put([setting("back")]);
  for (const s of [A, R.s, J.s, A]) await s.scan();
  expect(ids("J")).toContain("back");
  expect((await state("A")).pins[J.id]).toBeUndefined();
  expect((await A.devices()).map((d) => d.name).sort()).toEqual(["A", "R"]);
  // The laundering: the puppet confirms the device that brought it in.
  await J.s.confirm(R.id);
  await A.scan();
  expect(await device(A, R.id)).toMatchObject({ joined: "recovery", confirmed: false });
  // The owner removes the recovered device and makes new words: the puppet reads nothing written after.
  expect(await A.remove(R.id)).toBe("ok");
  expect(await A.regenerateRecovery()).toHaveLength(24);
  await A.put([setting("after")]);
  for (const s of [J.s, R.s, A, J.s]) await s.scan().catch(() => {});
  expect((await keysOf((await state("A")).gen)).filter((f) => !f.startsWith("recovery-"))).toEqual([`${aId}.key`]);
  expect(ids("J")).not.toContain("after");
});

it("a member that reads a confirmed recovered device's vouch before the confirmation takes it once the confirmation comes", async () => {
  const { A, aId, words } = await withWords();
  const C = (await pair(A, "C")).s;
  await C.scan();
  const R = await recovered("R", words);
  for (const s of [A, R.s, C]) await s.scan();
  expect(await A.confirm(R.id)).toBe("ok");
  for (const s of [R.s, A]) await s.scan();
  const J = await pair(R.s, "J");
  for (const s of [R.s, J.s, A]) await s.scan();
  // A's folder (its confirmation) reaches C after R's vouch: cloud lag.
  const aDir = join(h.vault, "gens", (await state("C")).gen, "devices", aId);
  await rename(aDir, `${aDir}.lag`);
  await C.scan();
  expect((await state("C")).pins[J.id]).toBeUndefined();
  await rename(`${aDir}.lag`, aDir);
  await J.s.put([setting("from-j")]);
  await J.s.scan();
  await C.scan();
  expect((await state("C")).pins[J.id]).toBeDefined();
  expect((await C.devices()).some((d) => d.id === J.id)).toBe(true);
  expect(ids("C")).toContain("from-j");
});

it("a recovered device nobody confirmed cannot grow what is set aside: the newest 64 vouches per voucher are kept", async () => {
  const { A, words } = await withWords();
  const R = await recovered("R", words);
  for (const s of [A, R.s, A]) await s.scan();
  const signer = newSigner(), pin = { pub: newIdentity().pub.toString("base64"), sig: signer.pub.toString("base64") };
  const recs = Array.from({ length: 2000 }, (_, i) => ({ kind: "device", id: `p${i}`, v: { c: 1e6 + i, d: R.id }, data: { name: "x", platform: "linux", ...pin, joined: "pairing", by: R.id } }));
  await writeChunk(await gen("R"), R.id, (await state("R")).seq + 1, h.signer("R"), recs);
  await A.scan();
  const kept = (await state("A")).parked?.by[R.id]?.map((r) => r.id);
  expect(kept).toHaveLength(64);
  expect(kept?.at(-1)).toBe("p1999");
});

it("a parked vouch goes with its voucher: the recovered device removed before anyone confirmed it brings nobody in", async () => {
  const { A, aId, words } = await withWords();
  const R = await recovered("R", words);
  await A.scan();
  await age(aId, 8);
  const J = await pair(R.s, "J");
  for (const s of [R.s, J.s, A]) await s.scan();
  expect((await state("A")).parked?.by[R.id]?.map((r) => r.id)).toEqual([J.id]);
  expect(await A.remove(R.id)).toBe("ok");
  for (const s of [A, R.s, J.s, A]) await s.scan().catch(() => {});
  // A moved to a new generation: what was parked in the old one counts no more.
  const st = await state("A");
  expect(st.parked?.gen).not.toBe(st.gen);
  expect(st.pins[J.id]).toBeUndefined();
});

it.each(["confirmedBy", "foreign-version", "member-record-first"] as const)("someone with the words cannot join as anything but an unconfirmed recovery (%s), and gets no later key", async (variant) => {
  const { A, aId, words } = await withWords();
  const m = member(words), J = await pair(A, "J"), K = await pair(A, "K");
  const g = await gen("A"), signer = newSigner(), pin = { pub: newIdentity().pub.toString("base64"), sig: signer.pub.toString("base64") };
  const own = { name: "P", platform: "linux", ...pin, joined: "recovery", proof: vouchProof(hk(m.salt, "ressac-recovery-vouch"), "puppet", pin.pub, pin.sig).toString("base64") };
  const paired = { name: "Mac", platform: "darwin", ...pin, joined: "pairing" };
  const rec = (c: number, d: string, data: object) => ({ kind: "device", id: "puppet", v: { c, d }, data });
  // Its proven record says it is confirmed already.
  if (variant === "confirmedBy") await writeChunk(g, "puppet", 1, signer.priv, [rec(1e5, "puppet", { ...own, confirmedBy: "whoever" })]);
  // Before the proven record, one that says it was paired, under another device's version.
  if (variant === "foreign-version") await writeChunk(g, "puppet", 1, signer.priv, [rec(1e5, "zzz", paired), rec(1e5 + 1, "puppet", own)]);
  // A pinned writer (a removed device a late one still reads) first writes a record about it naming an honest device as its approver.
  if (variant === "member-record-first") {
    await writeChunk(g, K.id, (await state("K")).seq + 1, h.signer("K"), [rec(2e5, K.id, { ...paired, by: aId })]);
    await writeChunk(g, "puppet", 1, signer.priv, [rec(1e5, "puppet", own)]);
  }
  for (let i = 0; i < 2; i++) await A.scan();
  const pinned = !!(await state("A")).pins.puppet;
  expect(pinned).toBe(variant !== "confirmedBy");
  if (pinned) expect(await device(A, "puppet")).toMatchObject({ joined: "recovery", confirmed: false });
  expect(await A.remove(J.id)).toBe("ok");
  expect(await keysOf(`3-${aId}`)).toEqual([`${aId}.key`, `${K.id}.key`, m.file].sort());
});


it("another device confirms a recovered one, which then removes like any member; it cannot confirm itself", async () => {
  const { A, aId, B, bId } = await two();
  const words = await A.createRecovery();
  await B.scan();
  const R = await recovered("R", words);
  for (const s of [A, B]) await s.scan();
  expect(await R.s.remove(bId)).toBe("refused");
  expect(await R.s.confirm(aId)).toBe("refused");
  expect(await A.confirm("nobody")).toBe("refused");
  expect(await A.confirm(bId)).toBe("refused");

  // A patched recovered device writes its own confirmation, or says it was paired: the others keep what they know.
  const own = (await state("R")).known[`device/${R.id}`]!.data;
  const forged = async (seq: number, data: object) => {
    await writeChunk(await gen("R"), R.id, seq, h.signer("R"), [{ kind: "device", id: R.id, v: { c: 1e6 + seq, d: R.id }, data: { ...own, ...data } }]);
    for (const s of [A, B]) await s.scan();
    for (const s of [A, B]) expect(await device(s, R.id)).toMatchObject({ joined: "recovery", confirmed: false });
  };
  const seq = (await state("R")).seq;
  await forged(seq + 1, { confirmedBy: aId });
  await forged(seq + 2, { confirmedBy: R.id });
  await forged(seq + 3, { joined: "pairing", by: aId });

  expect(await A.confirm(R.id)).toBe("ok");
  expect(await device(A, R.id)).toMatchObject({ joined: "recovery", confirmed: true });
  await B.scan();
  expect(await device(B, R.id)).toMatchObject({ confirmed: true });
  // The restart folds back the chunks written by hand above, as a crash would have left them.
  const R2 = engine("R");
  await R2.start(); R2.stop();
  await R2.scan();
  expect(await device(R2, R.id)).toMatchObject({ self: true, confirmed: true });
  expect(await R2.remove(bId)).toBe("ok");
  await A.scan();
  expect((await A.devices()).map((d) => d.name).sort()).toEqual(["A", "R"]);
});

it("words made while another device opens a generation beside are not lost: their generation is opened again from the one that won", async () => {
  // B's id sorts first: its generation wins over A's.
  const { A, aId, B, bId, cId } = await three("bac");
  const words = await A.createRecovery();
  expect(await B.remove(cId)).toBe("ok");
  expect(recoveryOf("B")).toBeUndefined();
  for (let r = 0; r < 2; r++) { await A.scan(); await B.scan(); }
  for (const n of ["A", "B"]) expect((await state(n)).gen).toBe(`3-${aId}`);
  expect(await keysOf(`3-${aId}`)).toEqual([`${aId}.key`, `${bId}.key`, member(words).file].sort());
  await B.put([setting("fromB")]);
  const R = await recovered("R", words);
  expect((await state("R")).gen).toBe(`3-${aId}`);
  expect(ids("R")).toContain("fromB");
  expect((await R.s.devices()).map((d) => d.name).sort()).toEqual(["A", "B", "R"]);
});

it("new words that could not be put in place are not handed out, and the old ones go on working", async () => {
  const { A, aId, words: old } = await withWords();
  const dir = join(h.vault, "gens", `3-${aId}`);
  // The snapshot's folder takes no entry: the key files go out, the snapshot does not.
  await mkdir(join(dir, "devices"), { recursive: true });
  await chmod(join(dir, "devices"), 0o500);
  try {
    await expect(A.regenerateRecovery()).rejects.toThrow(/EACCES/);
    await expect(A.regenerateRecovery()).rejects.toThrow(/EACCES/);
  } finally { await chmod(join(dir, "devices"), 0o700); }
  await A.scan();
  await A.put([setting("later")]);
  expect((await state("A")).gen).toBe(`3-${aId}`);
  expect(await keysOf(`3-${aId}`)).toEqual([`${aId}.key`, member(old).file].sort());
  expect(recoveryOf("A")!.pub).toBe(member(old).pub.toString("base64"));
  expect((h.ring("A") as { next?: unknown }).next).toBeUndefined();
  expect(ids((await recovered("R", old), "R"))).toContain("later");
});

it("words replaced while a removal was cut short: the key the old words' member was handed is not the one used", async () => {
  const { A, aId, B, bId } = await two();
  const old = await A.createRecovery();
  await B.scan();
  const dir = join(h.vault, "gens", `3-${aId}`), stale = join(dir, "keys", member(old).file);
  await mkdir(join(dir, "devices"), { recursive: true });
  await chmod(join(dir, "devices"), 0o500);
  let first: Buffer;
  try {
    await expect(A.remove(bId)).rejects.toThrow(/EACCES/);
    first = await readFile(stale);
  } finally { await chmod(join(dir, "devices"), 0o700); }
  const words = await A.regenerateRecovery();
  await A.put([setting("after")]);
  expect(await keysOf(`3-${aId}`)).toEqual([`${aId}.key`, member(words).file].sort());
  // The cloud kept the first attempt's file.
  await writeFile(stale, first!);
  const O = await recovered("O", old);
  expect((await state("O")).gen).toBe(`2-${aId}`);
  expect(ids("O")).not.toContain("after");
  expect(ids((await recovered("N", words), "N"))).toContain("after");
});

it("words never handed out (the app stopped first) are not put in place at the next start", async () => {
  const { A, aId, words } = await withWords();
  const ring = h.ring("A") as Record<string, unknown>, st = await state("A");
  await h.stores.A!.write(Buffer.from(JSON.stringify({ ...ring, next: { pub: newIdentity().pub.toString("base64"), salt: randomBytes(32).toString("base64") } })).toString("base64"));
  await writeFile(h.stateFile("A"), JSON.stringify({ ...st, creating: { gen: `3-${aId}`, exclude: [] } }));
  A.stop();
  const A2 = engine("A");
  await A2.start(); A2.stop();
  await A2.scan();
  expect((await state("A")).gen).toBe(`3-${aId}`);
  expect(await keysOf(`3-${aId}`)).toEqual([`${aId}.key`, member(words).file].sort());
  expect((h.ring("A") as { next?: unknown }).next).toBeUndefined();
  expect(recoveryOf("A")!.pub).toBe(member(words).pub.toString("base64"));
});

it("a recovered device nobody confirmed gets no key of a generation another device opens: it recovers again", async () => {
  const { A, aId, words } = await withWords();
  const R = await recovered("R", words);
  await A.scan();
  expect((await A.devices()).map((d) => d.name).sort()).toEqual(["A", "R"]);
  const J = await pair(A, "J");
  expect(await A.remove(J.id)).toBe("ok");
  expect(await keysOf(`3-${aId}`)).toEqual([`${aId}.key`, member(words).file].sort());
  expect((await A.devices()).map((d) => d.name)).toEqual(["A"]);
  await A.put([setting("after")]);
  await R.s.scan();
  expect(R.s.status().kind).toBe("pairing-needed");
  expect(ids("R")).not.toContain("after");
  expect(ids((await recovered("R2", words), "R2"))).toContain("after");
});

it("a removed device that kept the words' secret plants a recovered puppet: a lagging device that read it does not take it into the generation it opens", async () => {
  // B's id sorts first: the generation it opens wins over A's.
  const { A, aId, B, bId, C, cId } = await three("bac");
  const words = await A.createRecovery();
  for (let r = 0; r < 2; r++) for (const s of [A, B, C]) await s.scan();
  const old = await gen("C"), m = member(words);
  expect(old.id).toBe(`2-${aId}`);
  expect(await A.remove(cId)).toBe("ok");
  // B has not received A's generation yet.
  const away = join(h.root, "held");
  await rename(join(h.vault, "gens", `3-${aId}`), away);
  // C still holds the old generation's key and the secret: it writes a device that proves the words.
  const signer = newSigner(), pin = { pub: newIdentity().pub.toString("base64"), sig: signer.pub.toString("base64") };
  await writeChunk(old, "puppet", 1, signer.priv, [{ kind: "device", id: "puppet", v: { c: 1e6, d: "puppet" },
    data: { name: "P", platform: "linux", ...pin, joined: "recovery", proof: vouchProof(hk(m.salt, "ressac-recovery-vouch"), "puppet", pin.pub, pin.sig).toString("base64") } }]);
  await B.scan();
  expect(await device(B, "puppet")).toMatchObject({ joined: "recovery", confirmed: false });
  expect(await B.remove(cId)).toBe("ok");
  await rename(away, join(h.vault, "gens", `3-${aId}`));
  for (let r = 0; r < 2; r++) { await A.scan(); await B.scan(); }
  for (const n of ["A", "B"]) {
    expect((await state(n)).gen).toBe(`3-${bId}`);
    expect(Object.keys((await state(n)).pins).sort()).toEqual([aId, bId].sort());
  }
  expect(await keysOf(`3-${bId}`)).toEqual([`${aId}.key`, `${bId}.key`, m.file].sort());
  expect(await readdir(join(h.vault, "gens"))).not.toContain(`4-${aId}`);
});

it("words whose generation is written are handed out even when this device could not enter it yet", async () => {
  // A key store that refuses its second write from now: the pending member is stored, the new generation's key is not.
  const inner = newStore();
  let left = Infinity;
  const store = { ...inner, get v() { return inner.v; }, read: inner.read, remove: inner.remove, write: async (x: string) => { if (left-- <= 0) throw new Error("locked"); await inner.write(x); } };
  const A = engine("A", { store });
  await A.enable(h.folder);
  await A.put([setting("s1")]);
  const aId = await h.selfId(A);
  left = 1;
  const words = await A.createRecovery();
  expect(words).toHaveLength(24);
  expect((await state("A")).gen).toBe(`1-${aId}`);
  expect(await keysOf(`2-${aId}`)).toEqual([`${aId}.key`, member(words).file].sort());
  expect(ids((await recovered("R", words), "R"))).toEqual(["s1"]);
  left = Infinity;
  await A.scan();
  expect((await state("A")).gen).toBe(`2-${aId}`);
  expect(recoveryOf("A")!.pub).toBe(member(words).pub.toString("base64"));
});

it.each(["pairing", "recovery"] as const)("a %s puppet a removed device vouches for where a late device still reads is left out when the removal is redone", async (how) => {
  // B's id sorts first: the generation it opens wins over A's.
  const { A, aId, B, bId, C, cId } = await three("bac");
  const D = await pair(A, "D", { lead: "d" });
  // E was added by C before anyone removed C: it stays.
  const E = await pair(C, "E", { lead: "e" });
  const all = async () => { for (let r = 0; r < 3; r++) for (const x of [A, B, C, D.s, E.s]) await x.scan(); };
  await all();
  const words = await A.createRecovery();
  await all();
  const old = await gen("C"), m = member(words);
  expect(old.id).toBe(`2-${aId}`);
  expect(Object.keys((await state("B")).pins)).toHaveLength(5);
  expect(await A.remove(cId)).toBe("ok");
  // B has not received A's generation yet; C, removed, still writes where B reads.
  const away = join(h.root, "held");
  await rename(join(h.vault, "gens", `3-${aId}`), away);
  const signer = newSigner(), pin = { pub: newIdentity().pub.toString("base64"), sig: signer.pub.toString("base64") };
  const data = { name: "P", platform: "linux", ...pin };
  const v = { c: 1e6, d: cId }, seq = (await state("C")).seq + 1;
  if (how === "pairing") await writeChunk(old, cId, seq, h.signer("C"), [{ kind: "device", id: "puppet", v, data: { ...data, joined: "pairing", by: cId } }]);
  else {
    const own = { ...data, joined: "recovery", proof: vouchProof(hk(m.salt, "ressac-recovery-vouch"), "puppet", pin.pub, pin.sig).toString("base64") };
    await writeChunk(old, "puppet", 1, signer.priv, [{ kind: "device", id: "puppet", v: { c: 1e5, d: "puppet" }, data: own }]);
    await writeChunk(old, cId, seq, h.signer("C"), [{ kind: "device", id: "puppet", v, data: { ...own, confirmedBy: cId } }]);
  }
  await B.scan();
  expect(await device(B, "puppet")).toMatchObject({ joined: how, confirmed: true });
  expect(await B.remove(D.id)).toBe("ok");
  expect(await keysOf(`3-${bId}`)).toContain("puppet.key");
  await rename(away, join(h.vault, "gens", `3-${aId}`));
  for (let r = 0; r < 3; r++) for (const x of [A, B, E.s]) await x.scan();
  for (const n of ["A", "B", "E"]) {
    expect((await state(n)).gen).toBe(`4-${aId}`);
    expect(Object.keys((await state(n)).pins).sort()).toEqual([aId, bId, E.id].sort());
  }
  expect(await keysOf(`4-${aId}`)).toEqual([`${aId}.key`, `${bId}.key`, `${E.id}.key`, m.file].sort());
});

it("a device paired just before a removal, whose vouch could not be sent yet, stays a member through the generations opened", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const aId = await h.selfId(A), K = await pair(A, "K"), L = await pair(A, "L"), g = (await state("A")).gen;
  const J = engine("J"), st = await J.join(h.folder);
  if (st.kind !== "joining") throw new Error(st.kind);
  const jId = await h.requestId();
  expect(await A.approve(jId, st.code)).toBe("ok");
  await J.start();
  await expect.poll(async () => (await h.chunksOf(g, jId)).length, { timeout: 15_000 }).toBeGreaterThan(0);
  J.stop();
  // A reads J's first chunk and pins it, but cannot write its vouch: it stays waiting.
  const aDir = join(h.vault, "gens", g, "devices", aId);
  await chmod(aDir, 0o500);
  try { await expect(A.scan()).rejects.toThrow(/EACCES/); } finally { await chmod(aDir, 0o700); }
  expect((await state("A")).pins[jId]).toBeDefined();
  expect((await state("A")).known[`device/${jId}`]).toBeUndefined();

  expect(await A.remove(K.id)).toBe("ok");
  expect(await keysOf(`2-${aId}`)).toEqual([`${aId}.key`, `${jId}.key`, `${L.id}.key`].sort());
  expect((await A.devices()).map((d) => d.name).sort()).toEqual(["A", "J", "L"]);
  expect(await A.remove(L.id)).toBe("ok");
  expect(await keysOf(`3-${aId}`)).toEqual([`${aId}.key`, `${jId}.key`].sort());
  expect((await state("A")).pins[jId]).toBeDefined();
  expect(await device(A, jId)).toMatchObject({ name: "J", joined: "pairing", confirmed: true });
  // J follows, and is told it is vouched for.
  for (let r = 0; r < 3; r++) { await J.scan(); await A.scan(); }
  expect((await state("J")).gen).toBe(`3-${aId}`);
  expect(J.status().kind).toBe("on");
});

it("words that open two generations leaving out each other's creator: a conflict that names the folder, nothing joined", async () => {
  const { A, aId, B, bId } = await three();
  const words = await A.createRecovery();
  for (let r = 0; r < 2; r++) { await A.scan(); await B.scan(); }
  // Each removes the other without seeing the other's generation.
  expect(await A.remove(bId)).toBe("ok");
  const away = join(h.root, "held"), ga = join(h.vault, "gens", `2-${aId}`);
  await rename(ga, away);
  expect(await B.remove(aId)).toBe("ok");
  await rename(away, ga);
  const R = engine("R");
  // The pane's « Rejumeler cet appareil » joins in that folder.
  expect(await R.recover(h.folder, words)).toEqual({ kind: "error", message: "Conflit entre appareils retirés : rejumelez cet appareil", folder: h.folder, conflict: true });
  expect(R.status()).toMatchObject({ kind: "error", folder: h.folder });
});

it("a keychain refusing the recovered keyring leaves nothing: no state, no key in memory, and later polls stay off the vault", async () => {
  const { A, words } = await withWords();
  const store = newStore();
  const R = engine("R", { store: { get v() { return store.v; }, read: store.read, remove: store.remove, write: () => Promise.reject(new Error("Écriture au trousseau impossible")) } });
  expect(await R.recover(h.folder, words)).toEqual({ kind: "error", message: "Error: Écriture au trousseau impossible" });
  await expect(readFile(h.stateFile("R"))).rejects.toThrow();
  await R.scan();
  expect(R.status().kind).not.toBe("on");
  await A.scan();
  expect((await A.devices()).map((d) => d.name)).toEqual(["A"]);
});

it("no member may hold an id under the recovery member's prefix: a table naming one is refused whole", async () => {
  const { A, aId } = await withWords();
  A.stop();
  const s = await state("A"), pin = s.pins[aId]!;
  await writeFile(h.stateFile("A"), JSON.stringify({ ...s, pins: { ...s.pins, [`recovery-${"0".repeat(16)}`]: pin } }));
  const A2 = engine("A", { store: h.stores.A });
  await A2.start(); A2.stop();
  expect(A2.status().kind).not.toBe("on");
});
