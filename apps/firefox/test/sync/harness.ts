import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createSync, type Sync } from "../../host/sync/engine.ts";
import type { Gen } from "../../host/sync/log.ts";
import type { SyncRecord } from "../../shared/sync.ts";

// Device ids are random: `h.lead` sets the first characters of the next ones, so a test decides how two ids sort.
const uuid = vi.hoisted(() => ({ lead: "" }));
vi.mock("node:crypto", async (orig) => {
  const m = await orig<typeof import("node:crypto")>();
  return { ...m, randomUUID: () => uuid.lead + m.randomUUID().slice(uuid.lead.length) };
});

export type Store = { v: string | null; read(): Promise<string | null>; write(x: string): Promise<void>; remove(): Promise<void> };
type Pin = { sig: string; pub: string };
type State = {
  vaultId: string; deviceId: string; gen: string; seq: number; cursors: Record<string, number>; pins: Record<string, Pin>; pending?: unknown[];
  known: Record<string, { v: { c: number; d: string }; del?: true; data?: any }>; creating?: { gen: string; exclude: string[] }; conflict?: true; waiting?: true; parked?: { gen: string; by: Record<string, { id: string }[]> };
};

export const newStore = (): Store => {
  let v: string | null = null;
  return { get v() { return v; }, read: async () => v, write: async (x) => { v = x; }, remove: async () => { v = null; } };
};

/** A fresh cloud folder per test and engines named "A", "B"…, each with its own data folder and key store: a key reaches a device only through pairing or a new generation. */
export function harness(prefix: string) {
  const stores: Record<string, Store> = {};
  /** Each device's seal key store (state.json's sealed kinds). */
  const seals: Record<string, Store> = {};
  const got: Record<string, SyncRecord[]> = {};
  const running: Sync[] = [];
  const h = {
    root: "", folder: "", vault: "", stores, seals, got,
    set lead(x: string) { uuid.lead = x; },
    /** A new cloud folder (also run before each test): for one more run of a scenario. */
    async fresh() {
      running.splice(0).forEach((s) => s.stop());
      for (const k of Object.keys(stores)) delete stores[k];
      for (const k of Object.keys(seals)) delete seals[k];
      uuid.lead = "";
      h.root = await mkdtemp(join(tmpdir(), prefix));
      h.folder = join(h.root, "cloud");
      h.vault = join(h.folder, "Ressac Sync");
    },
    /** `store` reuses a key store (a restart of the same device). `seal: false`: no seal key store. */
    engine(name: string, o: { store?: Store; seal?: false; appVersion?: string; pollMs?: number; onChange?: () => void } = {}) {
      got[name] = [];
      stores[name] = o.store ?? stores[name] ?? newStore();
      const seal = o.seal === false ? undefined : (seals[name] ??= newStore());
      const s = createSync({ dataDir: join(h.root, name), appVersion: o.appVersion ?? "1.0.0", key: stores[name], seal, apply: (r) => got[name]!.push(...r.filter((x) => x.kind !== "device" && x.kind !== "alive")), pollMs: o.pollMs ?? 20, device: { name, platform: "linux" }, onChange: o.onChange });
      running.push(s);
      return s;
    },
    /** The keyring in a device's key store, as stored: `{ vaultId, gens: { <gen>: base64 }, identity, sign }`. */
    ring: (name: string) => JSON.parse(Buffer.from(stores[name]!.v!, "base64").toString()) as { vaultId: string; gens: Record<string, string>; identity: string; sign: string },
    signer: (name: string) => Buffer.from(h.ring(name).sign, "base64"),
    stateFile: (name: string) => join(h.root, name, "sync", "state.json"),
    state: async (name: string): Promise<State> => JSON.parse(await readFile(h.stateFile(name), "utf8")),
    /** The generation a device is on (or `id`), with the key its store holds for it: what log.ts needs to read or write there as that device. */
    async gen(name: string, id?: string): Promise<Gen> {
      const s = await h.state(name), g = id ?? s.gen;
      return { dir: join(h.vault, "gens", g), vaultId: s.vaultId, id: g, key: Buffer.from(h.ring(name).gens[g]!, "base64") };
    },
    /** The chunk files of a device in a generation, in order. */
    chunksOf: async (gen: string, id: string) => (await readdir(join(h.vault, "gens", gen, "devices", id)).catch(() => [] as string[])).filter((f) => f.endsWith(".chunk")).sort(),
    ids: (name: string) => got[name]!.map((r) => r.id),
    files: async (dir: string): Promise<string[]> =>
      (await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)),
    /** The joining device's id, from the one join.json in the vault. */
    requestId: async () => (await h.files(join(h.vault, "devices"))).find((f) => f.endsWith("join.json"))!.split("/").at(-2)!,
    selfId: async (s: Sync) => (await s.devices()).find((d) => d.self)!.id,
    /** Pair a new device through `approver` until it is vouched for, then stop its poll so the test drives its scans. */
    async pair(approver: Sync, name: string, o: { appVersion?: string; lead?: string } = {}) {
      const s = h.engine(name, o);
      if (o.lead) uuid.lead = o.lead;
      const st = await s.join(h.folder);
      if (st.kind !== "joining") throw new Error(st.kind);
      const id = await h.requestId();
      // Fails when the test file imported the engine before this harness: the mock above is then not in it.
      if (o.lead) expect(id.startsWith(o.lead)).toBe(true);
      expect(await approver.approve(id, st.code)).toBe("ok");
      await s.start();
      // The joiner opens the pair file and writes its record, the approver vouches on reading it, the joiner reads the vouch.
      await expect.poll(async () => { await approver.scan(); return s.status().kind; }, { timeout: 15_000 }).toBe("on");
      s.stop();
      return { s, id };
    },
    /** A creator and one device paired through it. */
    async two() {
      const A = h.engine("A");
      await A.enable(h.folder);
      const B = await h.pair(A, "B");
      return { A, aId: await h.selfId(A), B: B.s, bId: B.id, g: (await h.state("A")).gen };
    },
    /** A creator and two devices paired through it, every one knowing the others. Their ids sort A < B < C unless `leads` says otherwise. */
    async three(leads = "abc") {
      const A = h.engine("A");
      uuid.lead = leads[0]!;
      await A.enable(h.folder);
      const B = await h.pair(A, "B", { lead: leads[1] }), C = await h.pair(A, "C", { lead: leads[2] });
      uuid.lead = "";
      for (const s of [B.s, C.s, A]) await s.scan();
      return { A, aId: await h.selfId(A), B: B.s, bId: B.id, C: C.s, cId: C.id };
    },
  };
  beforeEach(() => h.fresh());
  afterEach(() => { running.splice(0).forEach((s) => s.stop()); vi.useRealTimers(); });
  return h;
}
