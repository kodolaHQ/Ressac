import { copyFile, mkdir, readdir, readFile, rename, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { codeSalt, pairInfo, pairSalt } from "../../host/sync/code.ts";
import { inspectFolder, type Sync } from "../../host/sync/engine.ts";
import { newIdentity, unwrap, wrap } from "../../host/sync/wrap.ts";
import { harness, newStore } from "./harness.ts";

const h = harness("ressac-pairing-");
const { engine, ring, selfId, requestId, got, stores } = h;
/** The `by` field of a device's record, as engine `name` stored it. */
const byOf = async (name: string, id: string) => (await h.state(name)).known[`device/${id}`]?.data?.by;
const codeOf = (s: Sync) => { const st = s.status(); if (st.kind !== "joining") throw new Error(st.kind); return st.code; };
/** No vault key and no private key of these engines, raw or base64, in any file of the folder. */
const noSecretsInFolder = async (...names: string[]) => {
  const secrets = names.flatMap((n) => [...Object.values(ring(n).gens), ring(n).identity, ring(n).sign]);
  for (const f of await h.files(h.folder)) {
    const bytes = await readFile(f);
    for (const b64 of secrets) {
      expect(bytes.includes(Buffer.from(b64, "base64"))).toBe(false);
      expect(bytes.includes(Buffer.from(b64))).toBe(false);
    }
  }
};
const pairFile = (approver: string, joiner: string) => join(h.vault, "devices", approver, "keys", "pair", `${joiner}.key`);
/** A code that differs from `code` in its first character. */
const wrongCode = (code: string) => (code[0] === "A" ? "B" : "A") + code.slice(1);
/** The joiner (its poll running) is a full member once its approver, scanning, has vouched for it and it has read the vouch. */
const joined = (approver: Sync, joiner: Sync) => expect.poll(async () => { await approver.scan(); return joiner.status().kind; }, { timeout: 15_000 }).toBe("on");

it("a device joins once one in the vault approves its code, then both sync", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  const st = await B.join(h.folder);
  expect(st).toMatchObject({ kind: "joining", folder: h.folder });
  const code = codeOf(B);
  expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  expect(stores.B!.v).toBeNull();
  const id = await requestId();
  expect(await A.requests()).toEqual([{ id, name: "B", platform: "linux" }]);
  expect(await A.approve(id, code.toLowerCase())).toBe("ok");
  const pair = join(h.vault, "devices", await selfId(A), "keys", "pair", `${id}.key`);
  await expect(readFile(pair)).resolves.toBeTruthy();
  await B.start();
  // It holds the key, but is no full member until its approver has vouched for it.
  await expect.poll(() => B.status(), { timeout: 10_000 }).toEqual({ kind: "waiting", folder: h.folder });
  expect(ring("B").gens).toEqual(ring("A").gens);
  expect(typeof ring("B").identity).toBe("string");
  await expect.poll(async () => (await B.devices()).length, { timeout: 10_000 }).toBe(2);
  // The joiner writes its own record, once it has opened the key: the approver learns of it by reading.
  await expect.poll(async () => { await A.scan(); return (await A.devices()).map((d) => d.joined).sort(); }, { timeout: 10_000 }).toEqual(["creator", "pairing"]);
  expect(await byOf("A", id)).toBe(await selfId(A));
  await joined(A, B);
  expect((await B.devices()).find((d) => d.self)).toMatchObject({ id, name: "B", joined: "pairing", by: await selfId(A) });
  // The pane shows who added a device: the creator has nobody.
  expect((await B.devices()).find((d) => !d.self)?.by).toBeUndefined();
  expect(await A.requests()).toEqual([]);
  await expect(readdir(join(h.vault, "devices", id))).resolves.not.toContain("join.json");
  await A.put([{ kind: "setting", id: "vimMode", data: true }]);
  await expect.poll(() => got.B!.map((r) => r.id), { timeout: 10_000 }).toContain("vimMode");
  // The approver dropped its pair file once it read a chunk from the new device (its own record).
  await expect(readFile(pair)).rejects.toThrow();
  await B.put([{ kind: "setting", id: "x", data: 1 }]);
  await A.scan();
  expect(got.A!.map((r) => r.id)).toContain("x");
  await noSecretsInFolder("A", "B");
});

it("a request left by a device that went away (its join.json untouched for an hour) is no longer listed; a waiting device keeps its own fresh", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  await B.join(h.folder);
  const id = await requestId();
  const file = join(h.vault, "devices", id, "join.json");
  const old = new Date(Date.now() - 2 * 3600_000);
  await utimes(file, old, old);
  expect(await A.requests()).toEqual([]);
  // B still waiting: its code renewal (every 10 minutes) touches the file, and the request is back.
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
  try {
    await B.start();
  } finally {
    clock.mockRestore();
  }
  expect((await stat(file)).mtimeMs).toBeGreaterThan(old.getTime() + 3600_000);
  expect((await A.requests()).map((r) => r.id)).toEqual([id]);
});

it("requests list the freshest first: the dialog shows the device that just asked, not one left from an earlier try", async () => {
  const A = engine("A"), B = engine("B"), C = engine("C");
  await A.enable(h.folder);
  await B.join(h.folder);
  const b = await requestId();
  const old = new Date(Date.now() - 20 * 60_000);
  await utimes(join(h.vault, "devices", b, "join.json"), old, old);
  await C.join(h.folder);
  const c = (await h.files(join(h.vault, "devices"))).filter((f) => f.endsWith("join.json")).map((f) => f.split("/").at(-2)!).find((x) => x !== b)!;
  expect((await A.requests()).map((r) => r.id)).toEqual([c, b]);
});

it("a keychain refusing the key undoes the join: no state, the request taken back, and a later join works", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  let refuse = true;
  const store = newStore();
  const B = engine("B", { store: { get v() { return store.v; }, read: store.read, remove: store.remove, write: (x) => (refuse ? Promise.reject(new Error("Écriture au trousseau impossible")) : store.write(x)) } });
  await B.join(h.folder);
  const id = await requestId();
  expect(await A.approve(id, codeOf(B))).toBe("ok");
  await B.start();
  await expect.poll(() => B.status(), { timeout: 10_000 }).toEqual({ kind: "error", message: "Écriture au trousseau impossible", folder: h.folder });
  await expect(stat(h.stateFile("B"))).rejects.toThrow();
  expect(await A.requests()).toEqual([]);
  await expect(stat(join(h.vault, "devices", id))).rejects.toThrow();
  B.stop();
  refuse = false;
  await B.join(h.folder);
  const again = (await h.files(join(h.vault, "devices"))).find((f) => f.endsWith("join.json"))!.split("/").at(-2)!;
  expect(again).not.toBe(id);
  expect(await A.approve(again, codeOf(B))).toBe("ok");
  await B.start();
  await joined(A, B);
});

it("the vault's own folder picked instead of the one holding it joins that vault, never a second one inside it", async () => {
  const A = engine("A"), B = engine("B"), C = engine("C");
  await A.enable(h.folder);
  expect(await inspectFolder(h.vault)).toBe("vault");
  expect(await B.join(h.vault)).toMatchObject({ kind: "joining", folder: h.folder });
  expect(await C.enable(h.vault)).toMatchObject({ folder: h.folder });
  expect(await readdir(h.vault)).not.toContain("Ressac Sync");
});

it("a wrong code is refused and the device keeps waiting for the right one", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  await B.join(h.folder);
  const code = codeOf(B), id = await requestId();
  await B.start();
  expect(await A.approve(id, "nope")).toBe("bad-code");
  expect(await A.approve("someone", code)).toBe("unknown");
  expect(await A.approve(id, wrongCode(code))).toBe("ok");
  await expect.poll(() => B.status(), { timeout: 10_000 }).toEqual({ kind: "joining", folder: h.folder, code, refused: true });
  expect(stores.B!.v).toBeNull();
  // A refused key makes no member: the request stays, so the right code can still be given.
  await A.scan();
  expect((await A.devices()).map((d) => d.id)).not.toContain(id);
  expect(await A.requests()).toEqual([{ id, name: "B", platform: "linux" }]);
  expect(await A.approve(id, code)).toBe("ok");
  await joined(A, B);
  await expect.poll(async () => { await A.scan(); return byOf("A", id); }, { timeout: 10_000 }).toBe(await selfId(A));
  expect(await A.requests()).toEqual([]);
});

it("a public key swapped in join.json gets nothing: the attacker cannot open the wrap and the joiner never joins", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  await B.join(h.folder);
  const code = codeOf(B), id = await requestId();
  const attacker = newIdentity();
  const req = join(h.vault, "devices", id, "join.json");
  await writeFile(req, JSON.stringify({ ...JSON.parse(await readFile(req, "utf8")), pub: attacker.pub.toString("base64") }));
  await B.start();
  expect(await A.approve(id, code)).toBe("ok");
  const blob = await readFile(join(h.vault, "devices", await selfId(A), "keys", "pair", `${id}.key`));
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
  await A.enable(h.folder);
  const self = await selfId(A);
  await mkdir(join(h.vault, "devices", self), { recursive: true });
  await writeFile(join(h.vault, "devices", self, "join.json"), JSON.stringify({ pub: newIdentity().pub.toString("base64"), name: "x", platform: "linux" }));
  expect(await A.approve(self, "AAAA-AAAA-AAAA")).toBe("unknown");
  await expect(readFile(pairFile(self, self))).rejects.toThrow();
});

it("a pair file wrapped to the joiner's real key but without the code is refused", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  await B.join(h.folder);
  const id = await requestId();
  const pub = Buffer.from(JSON.parse(await readFile(join(h.vault, "devices", id, "join.json"), "utf8")).pub, "base64");
  const fake = Buffer.from(JSON.stringify({ 1: Buffer.alloc(32, 7).toString("base64") }));
  await mkdir(join(h.vault, "devices", "evil", "keys", "pair"), { recursive: true });
  await writeFile(pairFile("evil", id), wrap(pub, fake, pairInfo(ring("A").vaultId, "evil", id)));
  await B.start();
  await expect.poll(() => B.status(), { timeout: 10_000 }).toMatchObject({ kind: "joining", refused: true });
  expect(stores.B!.v).toBeNull();
});

it("a genuine pair file moved to another device's folder does not open: the approver is bound", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  await B.join(h.folder);
  const code = codeOf(B), id = await requestId(), approver = await selfId(A);
  expect(await A.approve(id, code)).toBe("ok");
  await mkdir(join(h.vault, "devices", "other", "keys", "pair"), { recursive: true });
  await copyFile(pairFile(approver, id), pairFile("other", id));
  await rename(pairFile(approver, id), join(h.root, "held.key"));
  await B.start();
  await expect.poll(() => B.status(), { timeout: 10_000 }).toMatchObject({ kind: "joining", refused: true });
  await rename(join(h.root, "held.key"), pairFile(approver, id));
  await joined(A, B);
  await expect.poll(async () => { await A.scan(); return byOf("A", id); }, { timeout: 10_000 }).toBe(approver);
});

it("a crash right after the joiner stored its keyring still leaves it a member on restart", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  await B.join(h.folder);
  const id = await requestId(), store = stores.B!;
  expect(await A.approve(id, codeOf(B))).toBe("ok");
  const write = store.write;
  store.write = async (x) => { await write(x); throw new Error("crash"); };
  await B.start();
  await expect.poll(() => store.v, { timeout: 10_000 }).not.toBeNull();
  B.stop();
  store.write = write;
  const B2 = engine("B", { store });
  await B2.start();
  await joined(A, B2);
  await expect.poll(async () => { await A.scan(); return byOf("A", id); }, { timeout: 10_000 }).toBe(await selfId(A));
});

it("requests ignore members and malformed join.json files", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const self = await selfId(A);
  const put = async (dev: string, body: string) => {
    await mkdir(join(h.vault, "devices", dev), { recursive: true });
    await writeFile(join(h.vault, "devices", dev, "join.json"), body);
  };
  const pub = newIdentity().pub.toString("base64");
  await put(self, JSON.stringify({ pub, name: "me", platform: "linux" }));
  await put("bad-json", "{");
  await put("no-name", JSON.stringify({ pub, platform: "linux" }));
  await put("short-pub", JSON.stringify({ pub: Buffer.alloc(16).toString("base64"), name: "x", platform: "linux" }));
  await put("good", JSON.stringify({ pub, name: "ok", platform: "macos" }));
  expect(await A.requests()).toEqual([{ id: "good", name: "ok", platform: "macos" }]);
  // A name and a platform are shown as written by an unknown device: cut.
  await put("long", JSON.stringify({ pub, name: "n".repeat(500), platform: "p".repeat(500) }));
  expect((await A.requests()).find((r) => r.id === "long")).toEqual({ id: "long", name: "n".repeat(64), platform: "p".repeat(64) });
  expect(await A.approve("short-pub", "AAAA-AAAA-AAAA")).toBe("unknown");
});

it("a join given up takes its request back: the members no longer list it", async () => {
  const A = engine("A");
  await A.enable(h.folder);
  const J = engine("J");
  await J.join(h.folder);
  expect((await A.requests()).map((r) => r.name)).toEqual(["J"]);
  await J.disable();
  expect(await A.requests()).toEqual([]);
});

it("a code older than ten minutes is replaced, the identity kept", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  await B.join(h.folder);
  const code = codeOf(B), id = await requestId();
  const before = await readFile(join(h.vault, "devices", id, "join.json"), "utf8");
  await B.start();
  vi.setSystemTime(Date.now() + 11 * 60_000);
  await expect.poll(() => codeOf(B), { timeout: 10_000 }).not.toBe(code);
  expect(await readFile(join(h.vault, "devices", id, "join.json"), "utf8")).toBe(before);
  expect(await A.approve(id, codeOf(B))).toBe("ok");
  await joined(A, B);
});

it("the other devices take a joiner's chunks only once its approver has vouched for it", async () => {
  const A = engine("A"), B = engine("B");
  await A.enable(h.folder);
  await B.join(h.folder);
  const bId = await requestId();
  expect(await A.approve(bId, codeOf(B))).toBe("ok");
  await B.start();
  await expect.poll(async () => { await A.scan(); return byOf("A", bId); }, { timeout: 10_000 }).toBe(await selfId(A));
  B.stop();
  const C = engine("C");
  await C.join(h.folder);
  const cId = await requestId();
  expect(await A.approve(cId, codeOf(C))).toBe("ok");
  await C.start();
  await expect.poll(() => C.status().kind, { timeout: 10_000 }).toBe("waiting");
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
  await A.enable(h.folder);
  await B.join(h.folder);
  const id = await requestId(), store = stores.A!;
  expect(await A.approve(id, codeOf(B))).toBe("ok");
  A.stop();
  const A2 = engine("A", { store });
  await A2.start(); A2.stop();
  await B.start();
  await joined(A2, B);
  await expect.poll(async () => { await A2.scan(); return byOf("A", id); }, { timeout: 10_000 }).toBe(await selfId(A2));
});
