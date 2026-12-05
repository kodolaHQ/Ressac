import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newVaultKey } from "../../host/sync/crypto.ts";
import { createSync } from "../../host/sync/engine.ts";
import { writeChunk } from "../../host/sync/log.ts";
import { newer } from "../../host/sync/version.ts";
import type { SyncRecord } from "../../shared/sync.ts";

type State = { vaultId: string; deviceId: string; seq: number; known: Record<string, { v: { c: number; d: string }; data?: unknown }> };

let root: string;
let folder: string;
let vault: string;
let keyStore: { v: string | null; read(): Promise<string | null>; write(x: string): Promise<void>; remove(): Promise<void> };
const got: Record<string, SyncRecord[]> = {};

const engine = (name: string, appVersion = "1.0.0") => {
  got[name] = [];
  return createSync({ dataDir: join(root, name), appVersion, key: keyStore, apply: (r) => got[name]!.push(...r) });
};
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
  expect(JSON.parse(await readFile(join(vault, "vault.json"), "utf8"))).toEqual({ format: 1, vaultId: (await state("A")).vaultId, minWriter: "1.0.0" });
});

it("without the key a device needs pairing and writes nothing", async () => {
  await engine("A").enable(folder);
  await keyStore.remove();
  const B = engine("B");
  expect(await B.enable(folder)).toEqual({ kind: "pairing-needed", folder });
  await B.put([{ kind: "setting", id: "vimMode", data: true }]);
  expect(await readdir(vault)).toEqual(["vault.json"]);
});

it("one device's change reaches the other, and is never echoed back", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await B.scan();
  expect(got.B).toEqual([{ kind: "setting", id: "vimMode", v: { c: 1, d: (await state("A")).deviceId }, data: true }]);
  await B.put([{ kind: "setting", id: "vimMode", data: true }]);
  expect(await chunks((await state("B")).deviceId)).toBe(0);
});

it("concurrent writes converge on the version newer() picks, whatever B's clock says", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  vi.setSystemTime(Date.now() - 5 * 3600_000);
  await B.put([{ kind: "setting", id: "vimMode", data: false }]);
  await A.scan(); await B.scan();
  const a = (await state("A")).known["setting/vimMode"]!, b = (await state("B")).known["setting/vimMode"];
  expect(a).toEqual(b);
  const [va, vb] = [{ c: 1, d: (await state("A")).deviceId }, { c: 1, d: (await state("B")).deviceId }];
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
  expect(await chunks((await state("A")).deviceId)).toBe(0);
  expect(A.status()).toEqual({ kind: "update-needed", folder, min: "99.0.0" });
});

it("scan skips malformed records among good ones", async () => {
  const A = engine("A");
  await A.enable(folder);
  const { vaultId } = await state("A");
  const good = (id: string): SyncRecord => ({ kind: "setting", id, v: { c: 1, d: "other" }, data: id });
  const bad = [{ kind: "setting", id: "b1" }, { kind: 1, id: "b2", v: { c: 1, d: "other" } }, { kind: "setting", id: "b3", v: { c: "1", d: "other" } }, null];
  await writeChunk(vault, vaultId, "other", 1, Buffer.from(keyStore.v!, "base64"), [good("g1"), ...bad, good("g2")] as SyncRecord[]);
  await A.scan();
  expect(got.A!.map((r) => r.id)).toEqual(["g1", "g2"]);
});

it("after a crash between chunk and state, a restart never reuses a chunk name", async () => {
  const A = engine("A");
  await A.enable(folder);
  await A.put([{ kind: "setting", id: "x", data: 1 }]);
  const s = await state("A");
  await writeFile(join(root, "A", "sync", "state.json"), JSON.stringify({ ...s, seq: 0 }));
  const A2 = engine("A");
  await A2.start();
  A2.stop();
  await A2.put([{ kind: "setting", id: "x", data: 2 }]);
  expect(await chunks(s.deviceId)).toBe(2);
});

it("no byte of the key lands in the sync folder", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder); await B.enable(folder);
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await B.put([{ kind: "setting", id: "x", data: { a: 1 } }]);
  const raw = Buffer.from(keyStore.v!, "base64");
  expect(raw.length).toBe(newVaultKey().length);
  for (const f of await files(folder)) {
    const bytes = await readFile(f);
    expect(bytes.includes(raw)).toBe(false);
    expect(bytes.includes(Buffer.from(keyStore.v!))).toBe(false);
  }
});
