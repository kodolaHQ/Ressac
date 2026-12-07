import { chmod, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { Sync } from "../../host/sync/engine.ts";
import { writeChunk } from "../../host/sync/log.ts";
import { newer } from "../../host/sync/version.ts";
import type { SyncRecord } from "../../shared/sync.ts";
import { harness, newStore } from "./harness.ts";

// Paths whose write was fsynced, seen through a pass-through mock of open().
const synced = vi.hoisted(() => [] as string[]);
vi.mock("node:fs/promises", async (orig) => {
  const m = await orig<typeof import("node:fs/promises")>();
  const open: typeof m.open = async (...a) => {
    const h = await m.open(...a);
    const sync = h.sync.bind(h);
    h.sync = async () => { synced.push(String(a[0])); return sync(); };
    return h;
  };
  return { ...m, open };
});

const h = harness("ressac-engine-");
const { engine, two, three, pair, state, stateFile, ring, got, stores, chunksOf } = h;
const header = async () => JSON.parse(await readFile(join(h.vault, "vault.json"), "utf8"));
const setHeader = (j: unknown) => writeFile(join(h.vault, "vault.json"), JSON.stringify(j));
const vim = (data: unknown = true) => ({ kind: "setting", id: "vimMode", data });
/** The raw public key (base64) of a PKCS8 private key in base64. */
const pubOf = (priv: string) => Buffer.from(createPublicKey(createPrivateKey({ key: Buffer.from(priv, "base64"), format: "der", type: "pkcs8" })).export({ format: "jwk" }).x!, "base64url").toString("base64");

it("a new vault: one generation named after its creator, a fixed minWriter, the device listed as its creator", async () => {
  const A = engine("A");
  expect(await A.enable(h.folder)).toEqual({ kind: "on", folder: h.folder });
  const s = await state("A");
  expect(await header()).toEqual({ format: 1, vaultId: s.vaultId, minWriter: "0.1.39" });
  expect(s.gen).toBe(`1-${s.deviceId}`);
  expect(Object.keys(ring("A").gens)).toEqual([s.gen]);
  const list = await A.devices();
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ name: "A", platform: "linux", self: true, joined: "creator", confirmed: true });
  expect(typeof list[0]!.lastActive).toBe("number");
  expect(s.known[`device/${s.deviceId}`]!.data).toMatchObject({ pub: pubOf(ring("A").identity), sig: pubOf(ring("A").sign) });
});

it("a keyring without its state is no member: pairing is needed, nothing is read or written, whatever the folder holds", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const s = await state("A"), g = await h.gen("A");
  // Someone who holds the key (a removed device) plants a first device of its own.
  await writeChunk(g, "0", 1, h.signer("A"), [
    { kind: "device", id: "0", v: { c: 1, d: "0" }, data: { name: "X", platform: "linux", joined: "creator", pub: pubOf(ring("A").identity), sig: pubOf(ring("A").sign) } },
    { kind: "setting", id: "forged", v: { c: 1e9, d: "0" }, data: 666 },
  ]);
  // The same key store, a data folder with no state.
  const B = engine("B", { store: stores.A });
  expect(await B.enable(h.folder)).toEqual({ kind: "pairing-needed", folder: h.folder });
  const before = await h.files(h.vault);
  await B.put([vim()]);
  await B.scan();
  expect(B.status().kind).toBe("pairing-needed");
  expect(got.B).toEqual([]);
  expect(await B.devices()).toEqual([]);
  expect(await h.files(h.vault)).toEqual(before);
  expect(stores.A!.v).not.toBeNull();
  // The device that kept its state goes on, and never took the planted folder.
  await A.scan();
  expect(got.A).toEqual([]);
  expect((await state("A")).deviceId).toBe(s.deviceId);
});

it("minWriter is the vault format's floor, not the creator's version: an older compatible app still syncs", async () => {
  const A = engine("A", { appVersion: "2.0.0" });
  await A.enable(h.folder);
  expect((await pair(A, "B", { appVersion: "0.1.40" })).s.status()).toEqual({ kind: "on", folder: h.folder });
});

it("vault.json is fsynced before it is renamed into place", async () => {
  await engine("A").enable(h.folder);
  expect(synced.some((p) => p.startsWith(h.vault) && p.includes("vault.json"))).toBe(true);
});

it("a vault whose keyring could not be stored is not created: the next try makes a whole one", async () => {
  const A = engine("A"), store = stores.A!, write = store.write;
  store.write = async () => { throw new Error("locked"); };
  expect((await A.enable(h.folder)).kind).toBe("error");
  await expect(readdir(h.vault)).rejects.toThrow();
  store.write = write;
  expect((await A.enable(h.folder)).kind).toBe("on");
  expect(await A.devices()).toHaveLength(1);
});

it("a vault.json replaced by another vault means pairing: nothing is written or read", async () => {
  const { A, aId, B, g } = await two();
  await setHeader({ ...(await header()), vaultId: "someone-else" });
  const before = await chunksOf(g, aId);
  await A.put([vim()]);
  expect(await chunksOf(g, aId)).toEqual(before);
  expect(A.status()).toEqual({ kind: "pairing-needed", folder: h.folder });
  await B.scan();
  expect(B.status()).toEqual({ kind: "pairing-needed", folder: h.folder });
});

it("a change refused while vault.json is missing is kept and reaches the other device once it is back", async () => {
  const { A, aId, B, g } = await two();
  await rename(join(h.vault, "vault.json"), join(h.root, "vault.json"));
  const before = await chunksOf(g, aId);
  await A.put([vim()]);
  await A.put([vim(false), { kind: "setting", id: "x", data: 1 }]);
  expect(A.status().kind).toBe("error");
  expect(await chunksOf(g, aId)).toEqual(before);
  await rename(join(h.root, "vault.json"), join(h.vault, "vault.json"));
  await A.scan();
  expect((await state("A")).pending).toEqual([]);
  await B.scan();
  expect(got.B!.map((r) => [r.id, r.data])).toEqual([["vimMode", false], ["x", 1]]);
});

it("a change whose chunk write fails is kept and sent on the next pass", async () => {
  const { A, aId, B, g } = await two();
  const dir = join(h.vault, "gens", g, "devices", aId);
  await chmod(dir, 0o500);
  try {
    await expect(A.put([vim()])).rejects.toThrow();
  } finally { await chmod(dir, 0o700); }
  await A.put([]);
  await B.scan();
  expect(got.B!.map((r) => r.id)).toEqual(["vimMode"]);
});

it("a device below minWriter reads nothing and its cursors do not move", async () => {
  const A = engine("A", { appVersion: "2.0.0" });
  await A.enable(h.folder);
  const B = (await pair(A, "B")).s;
  const before = (await state("B")).cursors;
  await setHeader({ ...(await header()), minWriter: "2.0.0" });
  await A.put([vim()]);
  await B.scan();
  expect(got.B).toEqual([]);
  expect((await state("B")).cursors).toEqual(before);
  expect(B.status()).toEqual({ kind: "update-needed", folder: h.folder, min: "2.0.0" });
});

it("without the key a device needs pairing and writes nothing", async () => {
  await engine("A").enable(h.folder);
  const { deviceId, gen } = await state("A");
  const B = engine("B");
  expect(await B.enable(h.folder)).toEqual({ kind: "pairing-needed", folder: h.folder });
  await B.put([vim()]);
  expect(await readdir(h.vault)).toEqual(["gens", "vault.json"]);
  expect(await readdir(join(h.vault, "gens", gen, "devices"))).toEqual([deviceId]);
});

it("one device's change reaches the other, and is never echoed back", async () => {
  const { A, aId, B, bId, g } = await two();
  await A.put([vim()]);
  await B.scan();
  expect(got.B).toEqual([{ kind: "setting", id: "vimMode", v: (await state("A")).known["setting/vimMode"]!.v, data: true }]);
  expect(got.B![0]!.v.d).toBe(aId);
  const before = await chunksOf(g, bId);
  await B.put([vim()]);
  expect(await chunksOf(g, bId)).toEqual(before);
});

it("ifAbsent never overwrites a value the vault already holds", async () => {
  const { A, B } = await two();
  await A.put([vim()]);
  await B.scan();
  await B.put([vim(false), { kind: "setting", id: "new", data: 1 }], { ifAbsent: true });
  await A.scan(); await B.scan();
  expect((await state("B")).known["setting/vimMode"]!.data).toBe(true);
  expect((await state("A")).known["setting/new"]!.data).toBe(1);
});

it("concurrent writes converge on the version newer() picks, whatever B's clock says", async () => {
  const { A, B } = await two();
  vi.useFakeTimers({ toFake: ["Date"] });
  await A.put([vim(true)]);
  vi.setSystemTime(Date.now() - 5 * 3600_000);
  await B.put([vim(false)]);
  const va = (await state("A")).known["setting/vimMode"]!.v, vb = (await state("B")).known["setting/vimMode"]!.v;
  await A.scan(); await B.scan();
  const a = (await state("A")).known["setting/vimMode"]!, b = (await state("B")).known["setting/vimMode"]!;
  expect(a).toEqual(b);
  expect(a.data).toBe(newer(va, vb));
});

it("a device keeps the fields it does not know when it writes a record back", async () => {
  const { A, B } = await two();
  await A.put([{ kind: "setting", id: "x", data: { a: 1, future: 2 } }]);
  await B.scan();
  await B.put([{ kind: "setting", id: "x", data: { a: 3 } }]);
  await A.scan();
  expect((await state("A")).known["setting/x"]!.data).toEqual({ a: 3, future: 2 });
  expect(got.A!.at(-1)?.data).toEqual({ a: 3, future: 2 });
});

it("an app older than the vault's minWriter refuses to write", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const { deviceId, gen } = await state("A");
  await setHeader({ ...(await header()), minWriter: "99.0.0" });
  await A.put([vim()]);
  expect(await chunksOf(gen, deviceId)).toHaveLength(1); // only the device record from enable
  expect(A.status()).toEqual({ kind: "update-needed", folder: h.folder, min: "99.0.0" });
});

it("scan skips malformed records among good ones", async () => {
  const { A, bId, g } = await two();
  const good = (id: string): SyncRecord => ({ kind: "setting", id, v: { c: 1, d: bId }, data: id });
  const bad = [{ kind: "setting", id: "b1" }, { kind: 1, id: "b2", v: { c: 1, d: bId } }, { kind: "setting", id: "b3", v: { c: "1", d: bId } }, { kind: "a/b", id: "b4", v: { c: 1, d: bId } }, null];
  await writeChunk(await h.gen("B"), bId, (await chunksOf(g, bId)).length + 1, h.signer("B"), [good("g1"), ...bad, good("g2")] as SyncRecord[]);
  await A.scan();
  expect(got.A!.map((r) => r.id)).toEqual(["g1", "g2"]);
});

it("after a crash between chunk and state, a restart folds the lost chunk back and never reuses a name or version", async () => {
  const { A, aId, B, g } = await two();
  const before = await readFile(stateFile("A"), "utf8"), n = (await chunksOf(g, aId)).length;
  await A.put([{ kind: "setting", id: "x", data: 1 }]);
  const lost = (await state("A")).known["setting/x"]!.v.c;
  await writeFile(stateFile("A"), before); // the state save never happened
  const A2 = engine("A");
  await A2.start();
  A2.stop();
  await A2.put([{ kind: "setting", id: "x", data: 2 }]);
  const s = await state("A");
  expect(await chunksOf(g, aId)).toHaveLength(n + 2); // the lost x, the new x
  expect(s.known["setting/x"]!.v.c).toBe(lost + 1);
  await B.scan();
  expect((await state("B")).known["setting/x"]!.data).toBe(2);
});

it("onChange fires on a change, a throw in it never breaks start or the poll, and nothing fires after stop", async () => {
  let n = 0;
  const A = engine("A", { onChange: () => { n++; throw new Error("boom"); } });
  await A.start(); // the first poll's onChange throws: start still resolves
  expect(n).toBe(1);
  await expect(A.enable(h.folder)).resolves.toMatchObject({ kind: "on" });
  expect(n).toBe(2);
  A.stop();
  await A.disable();
  expect(n).toBe(2);
});

it("a corrupt state.json or vault.json gives a status, never a throw, and the poll recovers", async () => {
  await mkdir(join(h.root, "A", "sync"), { recursive: true });
  await writeFile(stateFile("A"), "{");
  const A = engine("A");
  await A.start();
  A.stop();
  expect(A.status()).toEqual({ kind: "off" });

  const B = engine("B");
  await B.enable(h.folder);
  const good = await readFile(join(h.vault, "vault.json"), "utf8");
  await writeFile(join(h.vault, "vault.json"), "{");
  await B.start();
  try {
    expect(B.status().kind).toBe("error");
    await writeFile(join(h.vault, "vault.json"), good);
    await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
  } finally { B.stop(); }

  await setHeader({ format: 1, vaultId: 3 });
  const C = engine("C");
  expect((await C.enable(h.folder)).kind).toBe("error");
  expect((await header()).vaultId).toBe(3);
});

it("a poll that fails shows an error, and the next good one restores the status", async () => {
  const { A, B } = await two();
  await B.start();
  const dir = join(h.root, "B", "sync");
  try {
    await chmod(dir, 0o500);
    await A.put([vim()]);
    await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("error");
    await chmod(dir, 0o700);
    await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
    await expect.poll(() => got.B!.map((r) => r.id), { timeout: 10_000 }).toContain("vimMode");
  } finally { B.stop(); await chmod(dir, 0o700); }
});

it("a key from another vault means pairing, and the previous vault stops", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const { deviceId, gen } = await state("A");
  const other = join(h.root, "other");
  await mkdir(join(other, "Ressac Sync"), { recursive: true });
  await writeFile(join(other, "Ressac Sync", "vault.json"), JSON.stringify({ format: 1, vaultId: "another", minWriter: "1.0.0" }));
  expect(await A.enable(other)).toEqual({ kind: "pairing-needed", folder: other });
  await A.put([vim()]);
  expect(await readdir(join(other, "Ressac Sync"))).toEqual(["vault.json"]);
  expect(await readdir(h.vault)).toEqual(["gens", "vault.json"]);
  expect(await chunksOf(gen, deviceId)).toHaveLength(1); // still only the device record
});

it("a scan that finds nothing new leaves state.json untouched", async () => {
  const { A, B } = await two();
  for (const [name, s] of [["A", A], ["B", B]] as const) {
    await s.scan();
    const before = await stat(stateFile(name));
    await s.scan();
    expect((await stat(stateFile(name))).mtimeMs).toBe(before.mtimeMs);
  }
});

it("no byte of a key lands in the sync folder", async () => {
  const { A, B } = await two();
  await A.put([vim()]);
  await B.put([{ kind: "setting", id: "x", data: { a: 1 } }]);
  const secrets = ["A", "B"].flatMap((n) => [...Object.values(ring(n).gens), ring(n).identity, ring(n).sign]);
  expect(secrets).toHaveLength(6);
  for (const f of await h.files(h.folder)) {
    const bytes = await readFile(f);
    for (const b64 of secrets) {
      expect(bytes.includes(Buffer.from(b64, "base64"))).toBe(false);
      expect(bytes.includes(Buffer.from(b64))).toBe(false);
    }
  }
});

it("a device that cannot write its own folder still reads the others", async () => {
  const { A, aId, B, g } = await two();
  await A.put([vim()]);
  const own = join(h.vault, "gens", g, "devices", aId);
  await chmod(own, 0o500);
  try {
    await expect(A.put([vim(false)])).rejects.toThrow();
    await B.put([{ kind: "setting", id: "appearance", data: "dark" }]);
    await expect(A.scan()).rejects.toThrow();
    expect(got.A!.map((r) => r.id)).toEqual(["appearance"]);
  } finally { await chmod(own, 0o700); }
  await A.scan();
  await B.scan();
  expect(got.B!.findLast((r) => r.id === "vimMode")?.data).toBe(false);
});

it("a key the store could not read at start is asked again by the poll", async () => {
  const { A, B } = await two();
  B.stop();
  const store = stores.B!, read = store.read;
  let locked = true;
  store.read = async () => { if (locked) throw new Error("keyring locked"); return read(); };
  const B2 = engine("B");
  await B2.start();
  expect(B2.status().kind).toBe("error");
  locked = false;
  await A.put([vim()]);
  await expect.poll(() => B2.status().kind, { timeout: 10_000 }).toBe("on");
  await expect.poll(() => got.B!.map((r) => r.id), { timeout: 10_000 }).toContain("vimMode");
});

it("a damaged pending entry in state.json is dropped, the good ones still go out", async () => {
  const { B } = await two();
  await writeFile(stateFile("A"), JSON.stringify({ ...(await state("A")), pending: [null, { kind: "setting" }, vim()] }));
  const A2 = engine("A");
  await A2.start(); A2.stop();
  await B.scan();
  expect(got.B!.map((r) => r.id)).toEqual(["vimMode"]);
});

it("a key store value that is not a usable keyring means pairing", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const good = ring("A"), gen = (await state("A")).gen;
  const enc = (j: unknown) => Buffer.from(JSON.stringify(j)).toString("base64");
  const { sign: _, ...unsigned } = good;
  for (const bad of ["!!!not base64!!!", Buffer.from("not json").toString("base64"), enc(unsigned),
    enc({ ...good, gens: { [gen]: Buffer.from("short").toString("base64") } }),
    enc({ ...good, gens: { nope: good.gens[gen] } }), enc({ ...good, gens: {} }), enc({ ...good, vaultId: "other" })]) {
    await stores.A!.write(bad);
    expect(await engine("A").enable(h.folder)).toEqual({ kind: "pairing-needed", folder: h.folder });
  }
  await stores.A!.write(enc(good));
  expect((await engine("A").enable(h.folder)).kind).toBe("on");
});

it("a paired device lists both devices after a scan", async () => {
  const { A, B } = await two();
  await A.scan(); await B.scan();
  for (const s of [A, B]) expect((await s.devices()).map((d) => d.name).sort()).toEqual(["A", "B"]);
  expect((await B.devices()).map((d) => [d.name, d.self, d.joined]).sort()).toEqual([["A", false, "creator"], ["B", true, "pairing"]]);
});

it("a creator whose vault is not 'on' right after creation still gets its device record out later", async () => {
  // minWriter is 0.1.39: an app at 0.0.0 creates the vault but may not write to it.
  const old = engine("old", { appVersion: "0.0.0" });
  expect((await old.enable(h.folder)).kind).toBe("update-needed");
  const { deviceId, gen } = await state("old");
  expect(await chunksOf(gen, deviceId)).toEqual([]);
  // The creator is upgraded: its next pass finds the vault on and sends the record.
  const old2 = engine("old");
  await old2.start(); old2.stop();
  expect(await chunksOf(gen, deviceId)).toHaveLength(1);
  expect((await old2.devices()).map((d) => d.name)).toEqual(["old"]);
});

it("a device record without a valid joined, name or pub is not a member", async () => {
  const { A, B } = await two();
  await A.put([
    { kind: "device", id: "bad1", data: { name: "x", platform: "linux", pub: "p", joined: "root" } },
    { kind: "device", id: "bad2", data: { name: "x", platform: "linux", joined: "pairing" } },
  ]);
  await B.scan();
  expect((await B.devices()).map((d) => d.name).sort()).toEqual(["A", "B"]);
});

it("a put cannot remove a device: that takes a new generation", async () => {
  const { A, B, bId } = await two();
  await A.put([{ kind: "device", id: bId, del: true }]);
  await B.scan(); await A.scan();
  for (const s of [A, B]) expect((await s.devices()).map((d) => d.name).sort()).toEqual(["A", "B"]);
});

it("re-enabling an existing vault writes no second device record and keeps the identity", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const before = stores.A!.v, { deviceId, gen } = await state("A");
  await A.enable(h.folder);
  expect(stores.A!.v).toBe(before);
  expect(await chunksOf(gen, deviceId)).toHaveLength(1);
  expect(await A.devices()).toHaveLength(1);
});

it("the identity survives a restart and still matches the device record", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const before = stores.A!.v;
  const A2 = engine("A");
  await A2.start(); A2.stop();
  expect(stores.A!.v).toBe(before);
  const s = await state("A");
  expect((s.known[`device/${s.deviceId}`]!.data as { pub: string }).pub).toBe(pubOf(ring("A").identity));
  expect((await A2.devices()).map((d) => d.self)).toEqual([true]);
});

/** The space records a device can give, or null when it gives none (off, unready). */
const spaces = async (s: Sync) => {
  const r = await s.records(["space"]);
  return r && r !== "unready" ? r : null;
};

it("records lists what this device knows of the kinds asked, tombstones included, and null while off", async () => {
  const off = engine("off");
  // Not loaded yet: off says nothing.
  expect(await off.records(["space"])).toBe("unready");
  await off.start();
  off.stop();
  expect(await off.records(["space"])).toBeNull();
  const { A, B, bId } = await two();
  await A.put([{ kind: "space", id: "s1", data: { name: "Perso" } }, vim()]);
  await expect.poll(async () => { await B.scan(); return (await spaces(B))?.records.length; }, { timeout: 10_000 }).toBe(1);
  const got = (await spaces(B))!;
  expect(got).toMatchObject({ self: bId, records: [{ kind: "space", id: "s1", data: { name: "Perso" } }] });
  expect(got.vaultId).toBe((await header()).vaultId);
  await A.put([{ kind: "space", id: "s1", del: true }]);
  await expect.poll(async () => { await B.scan(); return (await spaces(B))?.records[0]?.del; }, { timeout: 10_000 }).toBe(true);
});

it("records is unready until a restarted device has read the vault", async () => {
  const { B } = await two();
  B.stop();
  const B2 = engine("B");
  expect(await B2.records(["space"])).toBe("unready");
  await B2.start();
  B2.stop();
  expect(await B2.records(["space"])).toMatchObject({ records: [] });
});

it("a device that read the vault before answers records from its saved state while the folder is away, and keeps its puts for later", async () => {
  const { A, B } = await two();
  await A.put([{ kind: "space", id: "s1", data: { name: "Perso" } }]);
  await expect.poll(async () => { await B.scan(); return (await spaces(B))?.records.length; }, { timeout: 10_000 }).toBe(1);
  B.stop();
  // The drive is unmounted: the whole cloud folder is gone.
  const away = join(h.root, "away");
  await rename(h.folder, away);
  const B2 = engine("B");
  await B2.start();
  B2.stop();
  expect(B2.status().kind).toBe("error");
  expect((await spaces(B2))?.records).toMatchObject([{ id: "s1", data: { name: "Perso" } }]);
  await B2.put([{ kind: "space", id: "s1", data: { name: "Renamed" } }]);
  // Back next start: the saved change is shown and sent.
  await rename(away, h.folder);
  const B3 = engine("B");
  await B3.start();
  B3.stop();
  expect((await spaces(B3))?.records).toMatchObject([{ id: "s1", data: { name: "Renamed" } }]);
  await expect.poll(async () => { await A.scan(); return (await spaces(A))?.records[0]?.data; }, { timeout: 10_000 }).toEqual({ name: "Renamed" });
});

it("a device that never read the vault (a joiner's state) stays unready while the folder is away", async () => {
  const { B } = await two();
  B.stop();
  const s = await state("B");
  delete (s as { readBy?: string }).readBy;
  await writeFile(stateFile("B"), JSON.stringify(s));
  await rename(h.folder, join(h.root, "away"));
  const B2 = engine("B");
  await B2.start();
  B2.stop();
  expect(await B2.records(["space"])).toBe("unready");
});

it("a pending change shows in records as it will be written", async () => {
  const { A, aId, g } = await two();
  await A.put([{ kind: "space", id: "s1", data: { name: "Perso", icon: "x" } }, { kind: "space", id: "s2", data: { name: "Old" } }]);
  // A refused chunk write keeps the next changes in state.pending.
  const dir = join(h.vault, "gens", g, "devices", aId);
  await chmod(dir, 0o500);
  try {
    await expect(A.put([{ kind: "space", id: "s1", data: { name: "Neuf" } }])).rejects.toThrow();
    await A.put([{ kind: "space", id: "s2", data: { name: "New" } }], { ifAbsent: true }).catch(() => {});
    const by = Object.fromEntries((await spaces(A))!.records.map((r) => [r.id, r.data]));
    expect(by).toEqual({ s1: { name: "Neuf", icon: "x" }, s2: { name: "Old" } });
  } finally { await chmod(dir, 0o700); }
});

const login = (id: string, password: string) => ({ kind: "login", id, data: { origin: "https://a.test", username: "me", password } });
const logins = async (s: Sync) => { const r = await s.records(["login"]); return r === "unready" || r === null ? r : r.records; };
/** Restart `name` with its seal key gone (a reset keychain): loaded while the folder is away, so no pass has run yet. */
const restartSealLost = async (old: Sync, name: string) => {
  old.stop();
  await h.seals[name]!.remove();
  const away = join(h.root, "away");
  await rename(h.folder, away);
  const s = engine(name);
  await s.start();
  s.stop();
  return { s, back: () => rename(away, h.folder) };
};

it("a login's data never lands in state.json in clear, pending or written", async () => {
  const { A, aId, g } = await two();
  const dir = join(h.vault, "gens", g, "devices", aId);
  await chmod(dir, 0o500);
  try {
    await expect(A.put([login("g1", "pw-seal-test-1")])).rejects.toThrow();
  } finally { await chmod(dir, 0o700); }
  expect((await state("A")).pending).toHaveLength(1);
  expect(await readFile(stateFile("A"), "utf8")).not.toContain("pw-seal-test-1");
  await A.put([]);
  expect((await state("A")).known["login/g1"]).toBeDefined();
  expect(await readFile(stateFile("A"), "utf8")).not.toContain("pw-seal-test-1");
  // Still clear in memory: records gives the value back.
  expect(await logins(A)).toMatchObject([{ id: "g1", data: { password: "pw-seal-test-1" } }]);
});

it("a device whose seal key is lost reads the others' logins again from the vault, and sends nothing for them", async () => {
  const { A, B } = await two();
  await A.put([login("g1", "pw-seal-test-1")]);
  await expect.poll(async () => { await B.scan(); return (await logins(B) as SyncRecord[]).length; }, { timeout: 10_000 }).toBe(1);
  const v = (await state("A")).known["login/g1"]!.v;
  const { s: B2, back } = await restartSealLost(B, "B");
  expect(await logins(B2)).toBe("unready");
  await back();
  await B2.scan();
  expect(await logins(B2)).toMatchObject([{ id: "g1", v, data: { password: "pw-seal-test-1" } }]);
  expect(await readFile(stateFile("B"), "utf8")).not.toContain("pw-seal-test-1");
  await A.scan();
  expect(got.A!.filter((r) => r.kind === "login")).toEqual([]);
});

it("a device whose seal key is lost gets its own logins back from its chunks, version kept", async () => {
  const { A, B } = await two();
  await B.put([login("g2", "pw-seal-test-2")]);
  const v = (await state("B")).known["login/g2"]!.v;
  const { s: B2, back } = await restartSealLost(B, "B");
  expect(await logins(B2)).toBe("unready");
  await back();
  await B2.scan();
  expect(await logins(B2)).toMatchObject([{ id: "g2", v, data: { password: "pw-seal-test-2" } }]);
  await A.scan();
  expect(got.A!.filter((r) => r.kind === "login")).toHaveLength(1);
});

it("a device whose seal key is lost gets back, from a new generation's snapshot, logins written before it", async () => {
  const { A, B, C, cId } = await three();
  await C.put([login("g3", "pw-seal-test-3")]);
  await A.scan();
  expect(await A.remove(cId)).toBe("ok");
  await B.scan();
  expect((await state("B")).gen).toBe((await state("A")).gen);
  const v = (await state("A")).known["login/g3"]!.v;
  const { s: B2, back } = await restartSealLost(B, "B");
  await back();
  await B2.scan();
  expect(await logins(B2)).toMatchObject([{ id: "g3", v, data: { password: "pw-seal-test-3" } }]);
});

it("a key store that refuses the seal key is asked once per session, and nothing goes to disk in clear", async () => {
  const { A } = await two();
  let writes = 0;
  h.seals.A!.write = async () => { writes++; throw new Error("locked"); };
  await A.put([login("g1", "pw-seal-test-1")]);
  await A.put([login("g2", "pw-seal-test-2")]);
  await A.scan();
  expect(writes).toBe(1);
  const text = await readFile(stateFile("A"), "utf8");
  expect(text).not.toContain("pw-seal-test");
  expect(JSON.parse(text).known["login/g2"].sealed).toBe("");
});

it("without a seal key store, a login is saved as an empty seal, never in clear", async () => {
  const A = engine("A", { seal: false });
  await A.enable(h.folder);
  await A.put([login("g1", "pw-seal-test-1")]);
  const text = await readFile(stateFile("A"), "utf8");
  expect(text).not.toContain("pw-seal-test-1");
  expect(JSON.parse(text).known["login/g1"].sealed).toBe("");
});

it("a keychain refusing the new vault's keyring leaves no state: a restart finds sync off", async () => {
  const store = newStore();
  const A = engine("A", { store: { get v() { return store.v; }, read: store.read, remove: store.remove, write: () => Promise.reject(new Error("Écriture au trousseau impossible")) } });
  expect((await A.enable(h.folder)).kind).toBe("error");
  await expect(readFile(h.stateFile("A"))).rejects.toThrow();
  A.stop();
  const A2 = engine("A", { store });
  await A2.start(); A2.stop();
  expect(A2.status()).toEqual({ kind: "off" });
});
