import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { codeSalt, pairInfo, pairSalt } from "../../host/sync/code.ts";
import { createSync, type Sync } from "../../host/sync/engine.ts";
import { newIdentity, unwrap, wrap } from "../../host/sync/wrap.ts";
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
/** Each engine has its own key store: a joiner gets keys only through pairing. `store` reuses one (a restart). */
const engine = (name: string, store = newStore()) => {
  got[name] = [];
  stores[name] = store;
  const s = createSync({ dataDir: join(root, name), appVersion: "1.0.0", key: stores[name], apply: (r) => got[name]!.push(...r.filter((x) => x.kind !== "device")), pollMs: 20, device: { name, platform: "linux" } });
  running.push(s);
  return s;
};
const ring = (name: string) => JSON.parse(Buffer.from(stores[name]!.v!, "base64").toString());
const selfId = async (s: Sync) => (await s.devices()).find((d) => d.self)!.id;
const files = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
/** The joiner's id, from the one join.json in the vault. */
const requestId = async () => (await files(join(vault, "devices"))).find((f) => f.endsWith("join.json"))!.split("/").at(-2)!;
/** The `by` field of a device's record, as engine `name` stored it. */
const byOf = async (name: string, id: string) => JSON.parse(await readFile(join(root, name, "sync", "state.json"), "utf8")).known[`device/${id}`]?.data?.by;
const codeOf = (s: Sync) => { const st = s.status(); if (st.kind !== "joining") throw new Error(st.kind); return st.code; };
/** No vault key and no identity private key of these engines, raw or base64, in any file of the folder. */
const noSecretsInFolder = async (...names: string[]) => {
  const secrets = names.flatMap((n) => [...Object.values(ring(n).keys), ring(n).identity, ring(n).sign]) as string[];
  for (const f of await files(folder)) {
    const bytes = await readFile(f);
    for (const b64 of secrets) {
      expect(bytes.includes(Buffer.from(b64, "base64"))).toBe(false);
      expect(bytes.includes(Buffer.from(b64))).toBe(false);
    }
  }
};
const pairFile = (approver: string, joiner: string) => join(vault, "devices", approver, "keys", "pair", `${joiner}.key`);
/** A code that differs from `code` in its first character. */
const wrongCode = (code: string) => (code[0] === "A" ? "B" : "A") + code.slice(1);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ressac-pairing-"));
  folder = join(root, "cloud");
  vault = join(folder, "Ressac Sync");
});
afterEach(() => { running.splice(0).forEach((s) => s.stop()); vi.useRealTimers(); });

it("a device joins once one in the vault approves its code, then both sync", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  const st = await B.join(folder);
  expect(st).toMatchObject({ kind: "joining", folder });
  const code = codeOf(B);
  expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  expect(stores.B!.v).toBeNull();
  const id = await requestId();
  expect(await A.requests()).toEqual([{ id, name: "B", platform: "linux" }]);
  expect(await A.approve(id, code.toLowerCase())).toBe("ok");
  const pair = join(vault, "devices", await selfId(A), "keys", "pair", `${id}.key`);
  await expect(readFile(pair)).resolves.toBeTruthy();
  await B.start();
  await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
  expect(ring("B").keys).toEqual(ring("A").keys);
  expect(typeof ring("B").identity).toBe("string");
  await expect.poll(async () => (await B.devices()).length, { timeout: 10_000 }).toBe(2);
  // The joiner writes its own record, once it has opened the key: the approver learns of it by reading.
  await expect.poll(async () => { await A.scan(); return (await A.devices()).map((d) => d.joined).sort(); }, { timeout: 10_000 }).toEqual(["creator", "pairing"]);
  expect(await byOf("A", id)).toBe(await selfId(A));
  expect((await B.devices()).find((d) => d.self)).toMatchObject({ id, name: "B", joined: "pairing" });
  expect(await A.requests()).toEqual([]);
  await expect(readdir(join(vault, "devices", id))).resolves.not.toContain("join.json");
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await expect.poll(() => got.B!.map((r) => r.id), { timeout: 10_000 }).toContain("vimMode");
  // The approver dropped its pair file once it read a chunk from the new device (its own record).
  await expect(readFile(pair)).rejects.toThrow();
  await B.put([{ kind: "setting", id: "x", data: 1 }]);
  await A.scan();
  expect(got.A!.map((r) => r.id)).toContain("x");
  await noSecretsInFolder("A", "B");
});

it("a wrong code is refused and the device keeps waiting for the right one", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  await B.join(folder);
  const code = codeOf(B), id = await requestId();
  await B.start();
  expect(await A.approve(id, "nope")).toBe("bad-code");
  expect(await A.approve("someone", code)).toBe("unknown");
  expect(await A.approve(id, wrongCode(code))).toBe("ok");
  await expect.poll(() => B.status(), { timeout: 10_000 }).toEqual({ kind: "joining", folder, code, refused: true });
  expect(stores.B!.v).toBeNull();
  // A refused key makes no member: the request stays, so the right code can still be given.
  await A.scan();
  expect((await A.devices()).map((d) => d.id)).not.toContain(id);
  expect(await A.requests()).toEqual([{ id, name: "B", platform: "linux" }]);
  expect(await A.approve(id, code)).toBe("ok");
  await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
  await expect.poll(async () => { await A.scan(); return byOf("A", id); }, { timeout: 10_000 }).toBe(await selfId(A));
  expect(await A.requests()).toEqual([]);
});

it("a public key swapped in join.json gets nothing: the attacker cannot open the wrap and the joiner never joins", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  await B.join(folder);
  const code = codeOf(B), id = await requestId();
  const attacker = newIdentity();
  const req = join(vault, "devices", id, "join.json");
  await writeFile(req, JSON.stringify({ ...JSON.parse(await readFile(req, "utf8")), pub: attacker.pub.toString("base64") }));
  await B.start();
  expect(await A.approve(id, code)).toBe("ok");
  const blob = await readFile(join(vault, "devices", await selfId(A), "keys", "pair", `${id}.key`));
  const vaultId = ring("A").vaultId, approver = await selfId(A);
  const info = pairInfo(vaultId, approver, id);
  expect(unwrap(attacker.priv, blob, info)).toBeNull();
  // The raw code is not the salt: guessing it offline needs the slow hash per guess.
  expect(unwrap(attacker.priv, blob, info, codeSalt(code))).toBeNull();
  expect(unwrap(attacker.priv, blob, info, await pairSalt(wrongCode(code), vaultId, approver, id))).toBeNull();
  await expect.poll(() => B.status(), { timeout: 10_000 }).toMatchObject({ refused: true });
  expect(B.status().kind).toBe("joining");
  expect(stores.B!.v).toBeNull();
  await A.scan();
  expect((await A.devices()).map((d) => d.id)).not.toContain(id);
  await noSecretsInFolder("A");
});

it("approving a device already in the list does nothing, even with a join.json planted for it", async () => {
  const A = engine("A");
  await A.enable(folder);
  const self = await selfId(A);
  await writeFile(join(vault, "devices", self, "join.json"), JSON.stringify({ pub: newIdentity().pub.toString("base64"), name: "x", platform: "linux" }));
  expect(await A.approve(self, "AAAA-AAAA-AAAA")).toBe("unknown");
  await expect(readFile(pairFile(self, self))).rejects.toThrow();
});

it("a pair file wrapped to the joiner's real key but without the code is refused", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  await B.join(folder);
  const id = await requestId();
  const pub = Buffer.from(JSON.parse(await readFile(join(vault, "devices", id, "join.json"), "utf8")).pub, "base64");
  const fake = Buffer.from(JSON.stringify({ 1: Buffer.alloc(32, 7).toString("base64") }));
  await mkdir(join(vault, "devices", "evil", "keys", "pair"), { recursive: true });
  await writeFile(pairFile("evil", id), wrap(pub, fake, pairInfo(ring("A").vaultId, "evil", id)));
  await B.start();
  await expect.poll(() => B.status(), { timeout: 10_000 }).toMatchObject({ kind: "joining", refused: true });
  expect(stores.B!.v).toBeNull();
});

it("a genuine pair file moved to another device's folder does not open: the approver is bound", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  await B.join(folder);
  const code = codeOf(B), id = await requestId(), approver = await selfId(A);
  expect(await A.approve(id, code)).toBe("ok");
  await mkdir(join(vault, "devices", "other", "keys", "pair"), { recursive: true });
  await copyFile(pairFile(approver, id), pairFile("other", id));
  await rename(pairFile(approver, id), join(root, "held.key"));
  await B.start();
  await expect.poll(() => B.status(), { timeout: 10_000 }).toMatchObject({ kind: "joining", refused: true });
  await rename(join(root, "held.key"), pairFile(approver, id));
  await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
  await expect.poll(async () => { await A.scan(); return byOf("A", id); }, { timeout: 10_000 }).toBe(approver);
});

it("a crash right after the joiner stored its keyring still leaves it a member on restart", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  await B.join(folder);
  const id = await requestId(), store = stores.B!;
  expect(await A.approve(id, codeOf(B))).toBe("ok");
  const write = store.write;
  store.write = async (x) => { await write(x); throw new Error("crash"); };
  await B.start();
  await expect.poll(() => store.v, { timeout: 10_000 }).not.toBeNull();
  B.stop();
  store.write = write;
  const B2 = engine("B", store);
  await B2.start();
  await expect.poll(() => B2.status().kind, { timeout: 10_000 }).toBe("on");
  await expect.poll(async () => { await A.scan(); return byOf("A", id); }, { timeout: 10_000 }).toBe(await selfId(A));
});

it("requests ignore members and malformed join.json files", async () => {
  const A = engine("A");
  await A.enable(folder);
  const self = await selfId(A);
  const put = async (dev: string, body: string) => {
    await mkdir(join(vault, "devices", dev), { recursive: true });
    await writeFile(join(vault, "devices", dev, "join.json"), body);
  };
  const pub = newIdentity().pub.toString("base64");
  await put(self, JSON.stringify({ pub, name: "me", platform: "linux" }));
  await put("bad-json", "{");
  await put("no-name", JSON.stringify({ pub, platform: "linux" }));
  await put("short-pub", JSON.stringify({ pub: Buffer.alloc(16).toString("base64"), name: "x", platform: "linux" }));
  await put("good", JSON.stringify({ pub, name: "ok", platform: "macos" }));
  expect(await A.requests()).toEqual([{ id: "good", name: "ok", platform: "macos" }]);
  expect(await A.approve("short-pub", "AAAA-AAAA-AAAA")).toBe("unknown");
});

it("a code older than ten minutes is replaced, the identity kept", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  await B.join(folder);
  const code = codeOf(B), id = await requestId();
  const before = await readFile(join(vault, "devices", id, "join.json"), "utf8");
  await B.start();
  vi.setSystemTime(Date.now() + 11 * 60_000);
  await expect.poll(() => codeOf(B), { timeout: 10_000 }).not.toBe(code);
  expect(await readFile(join(vault, "devices", id, "join.json"), "utf8")).toBe(before);
  expect(await A.approve(id, codeOf(B))).toBe("ok");
  await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
});

it("the other devices take a joiner's chunks only once its approver has vouched for it", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  await B.join(folder);
  const bId = await requestId();
  expect(await A.approve(bId, codeOf(B))).toBe("ok");
  await B.start();
  await expect.poll(async () => { await A.scan(); return byOf("A", bId); }, { timeout: 10_000 }).toBe(await selfId(A));
  B.stop();
  const C = engine("C");
  await C.join(folder);
  const cId = await requestId();
  expect(await A.approve(cId, codeOf(C))).toBe("ok");
  await C.start();
  await expect.poll(() => C.status().kind, { timeout: 10_000 }).toBe("on");
  await C.put([{ kind: "setting", id: "from-c", data: 1 }]);
  C.stop();
  // A has not read C yet: B does not take C's chunks on C's word.
  await B.scan();
  expect((await B.devices()).map((d) => d.id)).not.toContain(cId);
  expect(got.B!.map((r) => r.id)).not.toContain("from-c");
  await A.scan();
  await B.scan();
  expect((await B.devices()).map((d) => d.id)).toContain(cId);
  expect(got.B!.map((r) => r.id)).toContain("from-c");
});

it("an approver that restarts before the joiner's first chunk still vouches for it", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(folder);
  await B.join(folder);
  const id = await requestId(), store = stores.A!;
  expect(await A.approve(id, codeOf(B))).toBe("ok");
  A.stop();
  const A2 = engine("A", store);
  await A2.start(); A2.stop();
  await B.start();
  await expect.poll(() => B.status().kind, { timeout: 10_000 }).toBe("on");
  await expect.poll(async () => { await A2.scan(); return byOf("A", id); }, { timeout: 10_000 }).toBe(await selfId(A2));
});
