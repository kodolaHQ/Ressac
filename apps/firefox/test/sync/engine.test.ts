import { chmod, mkdir, mkdtemp, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newVaultKey } from "../../host/sync/crypto.ts";
import { createSync, encodeKeyring } from "../../host/sync/engine.ts";
import { writeChunk } from "../../host/sync/log.ts";
import { newer } from "../../host/sync/version.ts";
import type { SyncRecord } from "../../shared/sync.ts";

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

type State = { vaultId: string; deviceId: string; seq: number; cursors: Record<string, number>; pending?: unknown[]; known: Record<string, { v: { c: number; d: string }; data?: unknown }> };

let root: string;
let folder: string;
let vault: string;
let keyStore: { v: string | null; read(): Promise<string | null>; write(x: string): Promise<void>; remove(): Promise<void> };
const got: Record<string, SyncRecord[]> = {};

const engine = (name: string, appVersion = "1.0.0", pollMs?: number) => {
  got[name] = [];
  return createSync({ dataDir: join(root, name), appVersion, key: keyStore, apply: (r) => got[name]!.push(...r.filter((x) => x.kind !== "device")), pollMs, device: { name, platform: "linux" } });
};
/** The raw epoch-1 key: the store holds the keyring JSON. */
const rawKey = () => Buffer.from(JSON.parse(Buffer.from(keyStore.v!, "base64").toString()).keys["1"], "base64");
/** The keyring in the store, as log.ts takes it (its signing key included). */
const ringOf = (vaultId: string) => ({ vaultId, keys: { 1: [rawKey()] }, sign: Buffer.from(JSON.parse(Buffer.from(keyStore.v!, "base64").toString()).sign, "base64") });
const stateFile = (name: string) => join(root, name, "sync", "state.json");
const state = async (name: string): Promise<State> => JSON.parse(await readFile(join(root, name, "sync", "state.json"), "utf8"));
const chunks = async (deviceId: string) => (await readdir(join(vault, "devices", deviceId)).catch(() => [])).length;
const files = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ressac-engine-"));
  folder = join(root, "cloud");
  vault = join(folder, "Ressac Sync");
  let v: string | null = null;
  keyStore = { get v() { return v; }, read: async () => v, write: async (x) => { v = x; }, remove: async () => { v = null; } };
});
afterEach(() => { vi.useRealTimers(); });

it("a second device joins the vault when the key is already there", async () => {
  const A = engine("A"), B = engine("B");
  expect((await A.enable(folder)).kind).toBe("on");
  expect(await B.enable(folder)).toEqual({ kind: "on", folder });
  expect((await state("A")).vaultId).toBe((await state("B")).vaultId);
  expect(JSON.parse(await readFile(join(vault, "vault.json"), "utf8"))).toEqual({ format: 1, vaultId: (await state("A")).vaultId, minWriter: "0.1.40" });
});

it("minWriter is the vault format's floor, not the creator's version: an older compatible app still syncs", async () => {
  await engine("A", "2.0.0").enable(folder);
  expect(await engine("B", "0.1.40").enable(folder)).toEqual({ kind: "on", folder });
});

it("vault.json is fsynced before it is renamed into place", async () => {
  await engine("A").enable(folder);
  expect(synced.some((p) => p.startsWith(vault) && p.includes("vault.json"))).toBe(true);
});

it("a vault.json replaced by another vault means pairing: nothing is written or read", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  const header = JSON.parse(await readFile(join(vault, "vault.json"), "utf8"));
  await writeFile(join(vault, "vault.json"), JSON.stringify({ ...header, vaultId: "someone-else" }));
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  expect(await chunks((await state("A")).deviceId)).toBe(1); // only the device record from enable
  expect(A.status()).toEqual({ kind: "pairing-needed", folder });
  await B.scan();
  expect(B.status()).toEqual({ kind: "pairing-needed", folder });
});

it("a change refused while vault.json is missing is kept and reaches the other device once it is back", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await rename(join(vault, "vault.json"), join(root, "vault.json"));
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await A.put([{ kind: "setting", id: "vimMode", data: false }, { kind: "setting", id: "x", data: 1 }]);
  expect(A.status().kind).toBe("error");
  expect(await chunks((await state("A")).deviceId)).toBe(1); // only the device record from enable
  await rename(join(root, "vault.json"), join(vault, "vault.json"));
  await A.scan();
  expect((await state("A")).pending).toEqual([]);
  await B.scan();
  expect(got.B!.map((r) => [r.id, r.data])).toEqual([["vimMode", false], ["x", 1]]);
});

it("a change whose chunk write fails is kept and sent on the next pass", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  const dir = join(vault, "devices", (await state("A")).deviceId);
  await chmod(dir, 0o500);
  try {
    await expect(A.put([{ kind: "setting", id: "vimMode", data: true }])).rejects.toThrow();
  } finally { await chmod(dir, 0o700); }
  await A.put([]);
  await B.scan();
  expect(got.B!.map((r) => r.id)).toEqual(["vimMode"]);
});

it("a device below minWriter reads nothing and its cursors do not move", async () => {
  const A = engine("A", "2.0.0"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  const header = JSON.parse(await readFile(join(vault, "vault.json"), "utf8"));
  await writeFile(join(vault, "vault.json"), JSON.stringify({ ...header, minWriter: "2.0.0" }));
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await B.scan();
  expect(got.B).toEqual([]);
  expect((await state("B")).cursors).toEqual({});
  expect(B.status()).toEqual({ kind: "update-needed", folder, min: "2.0.0" });
});

it("without the key a device needs pairing and writes nothing", async () => {
  await engine("A").enable(folder);
  await keyStore.remove();
  const B = engine("B");
  expect(await B.enable(folder)).toEqual({ kind: "pairing-needed", folder });
  await B.put([{ kind: "setting", id: "vimMode", data: true }]);
  expect(await readdir(vault)).toEqual(["devices", "vault.json"]);
  expect(await readdir(join(vault, "devices"))).toEqual([(await state("A")).deviceId]);
});

it("one device's change reaches the other, and is never echoed back", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await B.scan();
  expect(got.B).toEqual([{ kind: "setting", id: "vimMode", v: { c: 2, d: (await state("A")).deviceId }, data: true }]);
  await B.put([{ kind: "setting", id: "vimMode", data: true }]);
  expect(await chunks((await state("B")).deviceId)).toBe(0);
});

it("ifAbsent never overwrites a value the vault already holds", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await B.scan();
  await B.put([{ kind: "setting", id: "vimMode", data: false }, { kind: "setting", id: "new", data: 1 }], { ifAbsent: true });
  await A.scan(); await B.scan();
  expect((await state("B")).known["setting/vimMode"]!.data).toBe(true);
  expect((await state("A")).known["setting/new"]!.data).toBe(1);
});

it("concurrent writes converge on the version newer() picks, whatever B's clock says", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  vi.setSystemTime(Date.now() - 5 * 3600_000);
  await B.put([{ kind: "setting", id: "other", data: 0 }]); // B's counter reaches A's (A's device record took 1)
  await B.put([{ kind: "setting", id: "vimMode", data: false }]);
  await A.scan(); await B.scan();
  const a = (await state("A")).known["setting/vimMode"]!, b = (await state("B")).known["setting/vimMode"];
  // `at` is this device's own bookkeeping: the version and value are what must agree.
  expect({ v: a.v, data: a.data }).toEqual({ v: b!.v, data: b!.data });
  const [va, vb] = [{ c: 2, d: (await state("A")).deviceId }, { c: 2, d: (await state("B")).deviceId }];
  expect(a.data).toBe(newer(va, vb));
});

it("a device keeps the fields it does not know when it writes a record back", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "x", data: { a: 1, future: 2 } }]);
  await B.scan();
  await B.put([{ kind: "setting", id: "x", data: { a: 3 } }]);
  await A.scan();
  expect((await state("A")).known["setting/x"]!.data).toEqual({ a: 3, future: 2 });
  expect(got.A!.at(-1)?.data).toEqual({ a: 3, future: 2 });
});

it("an app older than the vault's minWriter refuses to write", async () => {
  const A = engine("A");
  await A.enable(folder);
  const header = JSON.parse(await readFile(join(vault, "vault.json"), "utf8"));
  await writeFile(join(vault, "vault.json"), JSON.stringify({ ...header, minWriter: "99.0.0" }));
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  expect(await chunks((await state("A")).deviceId)).toBe(1); // only the device record from enable
  expect(A.status()).toEqual({ kind: "update-needed", folder, min: "99.0.0" });
});

it("scan skips malformed records among good ones", async () => {
  const A = engine("A");
  await A.enable(folder);
  const { vaultId } = await state("A");
  const good = (id: string): SyncRecord => ({ kind: "setting", id, v: { c: 1, d: "other" }, data: id });
  const bad = [{ kind: "setting", id: "b1" }, { kind: 1, id: "b2", v: { c: 1, d: "other" } }, { kind: "setting", id: "b3", v: { c: "1", d: "other" } }, null];
  await writeChunk(vault, vaultId, "other", 1, ringOf(vaultId), [good("g1"), ...bad, good("g2")] as SyncRecord[]);
  await A.scan();
  expect(got.A!.map((r) => r.id)).toEqual(["g1", "g2"]);
});

it("after a crash between chunk and state, a restart folds the lost chunk back and never reuses a name or version", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  const before = await readFile(stateFile("A"), "utf8");
  await A.put([{ kind: "setting", id: "x", data: 1 }]);
  await writeFile(stateFile("A"), before); // the state save never happened
  const A2 = engine("A");
  await A2.start();
  A2.stop();
  await A2.put([{ kind: "setting", id: "x", data: 2 }]);
  const s = await state("A");
  expect(await chunks(s.deviceId)).toBe(3); // device record, lost x, new x
  expect(s.known["setting/x"]!.v.c).toBe(3);
  await B.scan();
  expect((await state("B")).known["setting/x"]!.data).toBe(2);
});

it("a corrupt state.json or vault.json gives a status, never a throw, and the poll recovers", async () => {
  await mkdir(join(root, "A", "sync"), { recursive: true });
  await writeFile(stateFile("A"), "{");
  const A = engine("A");
  await A.start();
  A.stop();
  expect(A.status()).toEqual({ kind: "off" });

  const B = engine("B", "1.0.0", 20);
  await B.enable(folder);
  const header = await readFile(join(vault, "vault.json"), "utf8");
  await writeFile(join(vault, "vault.json"), "{");
  await B.start();
  try {
    expect(B.status().kind).toBe("error");
    await writeFile(join(vault, "vault.json"), header);
    await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
  } finally { B.stop(); }

  await writeFile(join(vault, "vault.json"), JSON.stringify({ format: 1, vaultId: 3 }));
  const C = engine("C");
  expect((await C.enable(folder)).kind).toBe("error");
  expect(JSON.parse(await readFile(join(vault, "vault.json"), "utf8")).vaultId).toBe(3);
});

it("a poll that fails shows an error, and the next good one restores the status", async () => {
  const A = engine("A"), B = engine("B", "1.0.0", 20);
  await A.enable(folder); await B.enable(folder);
  await B.start();
  const dir = join(root, "B", "sync");
  try {
    await chmod(dir, 0o500);
    await A.put([{ kind: "setting", id: "vimMode", data: true }]);
    await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("error");
    await chmod(dir, 0o700);
    await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
    await expect.poll(() => got.B!.map((r) => r.id), { timeout: 10_000 }).toContain("vimMode");
  } finally { B.stop(); await chmod(dir, 0o700); }
});

it("new chunks are written in the highest epoch of the keyring", async () => {
  const A = engine("A");
  await A.enable(folder);
  const ring = JSON.parse(Buffer.from(keyStore.v!, "base64").toString());
  ring.keys["2"] = newVaultKey().toString("base64");
  await keyStore.write(Buffer.from(JSON.stringify(ring)).toString("base64"));
  const A2 = engine("A");
  await A2.start(); A2.stop();
  await A2.put([{ kind: "setting", id: "vimMode", data: true }]);
  const { deviceId } = await state("A");
  expect((await readFile(join(vault, "devices", deviceId, "00000002.chunk"))).readUInt32BE(0)).toBe(2);
});

it("a key from another vault means pairing, and the previous vault stops", async () => {
  const A = engine("A");
  await A.enable(folder);
  const deviceA = (await state("A")).deviceId;
  const other = join(root, "other");
  await mkdir(join(other, "Ressac Sync"), { recursive: true });
  await writeFile(join(other, "Ressac Sync", "vault.json"), JSON.stringify({ format: 1, vaultId: "another", minWriter: "1.0.0" }));
  expect(await A.enable(other)).toEqual({ kind: "pairing-needed", folder: other });
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  expect(await readdir(join(other, "Ressac Sync"))).toEqual(["vault.json"]);
  expect(await readdir(vault)).toEqual(["devices", "vault.json"]);
  expect(await chunks(deviceA)).toBe(1); // still only the device record
});

it("a scan that finds nothing new leaves state.json untouched", async () => {
  const A = engine("A");
  await A.enable(folder);
  const before = await stat(stateFile("A"));
  await A.scan();
  expect((await stat(stateFile("A"))).mtimeMs).toBe(before.mtimeMs);
});

it("no byte of the key lands in the sync folder", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await B.put([{ kind: "setting", id: "x", data: { a: 1 } }]);
  const ring = JSON.parse(Buffer.from(keyStore.v!, "base64").toString());
  const b64s = [...Object.values(ring.keys), ...(ring.identity ? [ring.identity] : [])] as string[];
  expect(rawKey().length).toBe(newVaultKey().length);
  for (const f of await files(folder)) {
    const bytes = await readFile(f);
    for (const b64 of b64s) {
      expect(bytes.includes(Buffer.from(b64, "base64"))).toBe(false);
      expect(bytes.includes(Buffer.from(b64))).toBe(false);
    }
  }
});

it("a device that cannot write its own folder still reads the others", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  const own = join(vault, "devices", (await state("A")).deviceId);
  await chmod(own, 0o500);
  try {
    await expect(A.put([{ kind: "setting", id: "vimMode", data: false }])).rejects.toThrow();
    await B.put([{ kind: "setting", id: "appearance", data: "dark" }]);
    await expect(A.scan()).rejects.toThrow();
    expect(got.A!.map((r) => r.id)).toEqual(["appearance"]);
  } finally { await chmod(own, 0o700); }
  await A.scan();
  await B.scan();
  expect(got.B!.findLast((r) => r.id === "vimMode")?.data).toBe(false);
});

it("a key the store could not read at start is asked again by the poll", async () => {
  const A = engine("A"), B = engine("B", "1.0.0", 20);
  await A.enable(folder); await B.enable(folder);
  const read = keyStore.read;
  let locked = true;
  keyStore.read = async () => { if (locked) throw new Error("keyring locked"); return read(); };
  const B2 = engine("B", "1.0.0", 20);
  try {
    await B2.start();
    expect(B2.status().kind).toBe("error");
    locked = false;
    await A.put([{ kind: "setting", id: "vimMode", data: true }]);
    await expect.poll(() => B2.status().kind, { timeout: 10_000 }).toBe("on");
    await expect.poll(() => got.B!.map((r) => r.id), { timeout: 10_000 }).toContain("vimMode");
  } finally { B2.stop(); B.stop(); }
});

it("a damaged pending entry in state.json is dropped, the good ones still go out", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  const s = await state("A");
  await writeFile(stateFile("A"), JSON.stringify({ ...s, pending: [null, { kind: "setting" }, { kind: "setting", id: "vimMode", data: true }] }));
  const A2 = engine("A");
  await A2.start(); A2.stop();
  await B.scan();
  expect(got.B!.map((r) => r.id)).toEqual(["vimMode"]);
});

it("a keyring too long for the key store is refused, never truncated", async () => {
  const keys: Record<number, Buffer[]> = {};
  for (let e = 1; e <= 100; e++) keys[e] = [newVaultKey()];
  expect(() => encodeKeyring({ vaultId: "v", keys })).toThrow(/trop long/);
  expect(encodeKeyring({ vaultId: "v", keys: { 1: [newVaultKey()] } }).length).toBeLessThan(3800);
});

it("a key store value that is not a usable keyring means pairing", async () => {
  const A = engine("A");
  await A.enable(folder);
  const good = JSON.parse(Buffer.from(keyStore.v!, "base64").toString());
  const enc = (j: unknown) => Buffer.from(JSON.stringify(j)).toString("base64");
  const k = good.keys["1"];
  for (const bad of ["!!!not base64!!!", Buffer.from("not json").toString("base64"),
    enc({ ...good, keys: { "1": Buffer.from("short").toString("base64") } }),
    enc({ ...good, keys: { "4294967296": k } }), enc({ ...good, keys: {} })]) {
    await keyStore.write(bad);
    expect(await engine("B").enable(folder)).toEqual({ kind: "pairing-needed", folder });
  }
});

it("the creator's device record lists the device, and a second engine sees it after a scan", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  const list = await A.devices();
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ name: "A", platform: "linux", self: true, joined: "creator", confirmed: true });
  expect(typeof list[0]!.lastActive).toBe("number");
  await B.enable(folder);
  await B.scan();
  expect((await B.devices()).map((d) => [d.name, d.self])).toEqual([["A", false]]);
});

it("the device record's pub is the keyring identity's public key", async () => {
  const A = engine("A");
  await A.enable(folder);
  const ring = JSON.parse(Buffer.from(keyStore.v!, "base64").toString());
  const priv = createPrivateKey({ key: Buffer.from(ring.identity, "base64"), format: "der", type: "pkcs8" });
  const x = createPublicKey(priv).export({ format: "jwk" }).x!;
  expect((await state("A")).known[`device/${(await state("A")).deviceId}`]!.data).toMatchObject({ pub: Buffer.from(x, "base64url").toString("base64") });
});

it("a creator whose vault is not 'on' right after creation still gets its device record out later", async () => {
  const A = engine("A"), B = engine("B");
  // minWriter is 0.1.40: an app at 0.0.0 creates the vault but may not write to it.
  const old = engine("old", "0.0.0");
  expect((await old.enable(folder)).kind).toBe("update-needed");
  await B.enable(folder);
  await B.scan();
  expect(await B.devices()).toEqual([]); // nothing written yet
  // The creator is upgraded: its next pass finds the vault on and sends the record.
  await keyStore.write(keyStore.v!);
  const old2 = engine("old", "1.0.0");
  await old2.start(); old2.stop();
  await B.scan();
  expect((await B.devices()).map((d) => d.name)).toEqual(["old"]);
});

it("a device record without a valid joined, name or pub is not a member", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([
    { kind: "device", id: "bad1", data: { name: "x", platform: "linux", pub: "p", joined: "root" } },
    { kind: "device", id: "bad2", data: { name: "x", platform: "linux", joined: "pairing" } },
  ]);
  await B.scan();
  expect((await B.devices()).map((d) => d.name)).toEqual(["A"]);
});

it("re-enabling an existing vault writes no second device record and keeps the identity", async () => {
  const A = engine("A");
  await A.enable(folder);
  const ring = keyStore.v, id = (await state("A")).deviceId;
  await A.enable(folder);
  expect(keyStore.v).toBe(ring);
  expect(await chunks(id)).toBe(1);
  expect(await A.devices()).toHaveLength(1);
});

it("the identity survives a restart and still matches the device record", async () => {
  const A = engine("A");
  await A.enable(folder);
  const ring = keyStore.v;
  const A2 = engine("A");
  await A2.start(); A2.stop();
  expect(keyStore.v).toBe(ring);
  const pub = ((await state("A")).known[`device/${(await state("A")).deviceId}`]!.data as { pub: string }).pub;
  const x = createPublicKey(createPrivateKey({ key: Buffer.from(JSON.parse(Buffer.from(ring!, "base64").toString()).identity, "base64"), format: "der", type: "pkcs8" })).export({ format: "jwk" }).x!;
  expect(pub).toBe(Buffer.from(x, "base64url").toString("base64"));
  expect((await A2.devices()).map((d) => d.self)).toEqual([true]);
});
