import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HOME_SOURCE_KIND, createHomeSourcesSync } from "../../host/sync-home-sources";
import type { SourceId, SyncedSource } from "../../host/home-sources";
import type { Change } from "../../core/sync/spaces";
import type { SyncRecord } from "../../shared/sync";

const PARIS = { name: "Paris", region: null, country: "France", latitude: 48.85, longitude: 2.35 };
const LYON = { name: "Lyon", region: null, country: "France", latitude: 45.76, longitude: 4.84 };
const FEED = { url: "https://site.fr/feed.xml", title: "Site" };
const OTHER_FEED = { url: "https://autre.fr/feed.xml", title: "Autre" };

let dir: string;
let vault: SyncRecord[];
let puts: Change[][];
let local: Record<SourceId, SyncedSource>;
let applied: [SourceId, SyncedSource][];
let n: number;
let syncVault: string | null;
let unready: boolean;
/** Offline: puts wait here, laid over the vault by records() as the engine does, until `flush()`. */
let offline: boolean;
let pending: Change[];
let bridge: ReturnType<typeof createHomeSourcesSync>;

function write(changes: Change[], device: string) {
  for (const c of changes) {
    vault = vault.filter((r) => r.kind !== c.kind || r.id !== c.id);
    vault.push({ kind: c.kind, id: c.id, v: { c: ++n, d: device }, data: c.data });
  }
}
/** The engine's flush: pending goes out with a version above every one seen. */
function flush() {
  write(pending.splice(0), "me");
}
/** Another device's record, written to the vault; returns it. */
function fromOther(id: SourceId, data: unknown): SyncRecord {
  write([{ kind: HOME_SOURCE_KIND, id, data }], "other");
  return vault.find((r) => r.id === id)!;
}
function make() {
  return createHomeSourcesSync({
    sync: {
      records: async (kinds) => {
        if (unready) return "unready";
        if (!syncVault) return null;
        // As the engine's records(): a pending change keeps the known record's version, with its data.
        const all = vault.map((r) => {
          const p = pending.find((c) => c.kind === r.kind && c.id === r.id);
          return p ? { ...r, data: p.data } : r;
        });
        for (const p of pending) if (!all.some((r) => r.kind === p.kind && r.id === p.id)) all.push({ kind: p.kind, id: p.id, v: { c: n + 1, d: "me" }, data: p.data });
        return { vaultId: syncVault, self: "me", records: all.filter((r) => kinds.includes(r.kind)) };
      },
      put: async (changes) => {
        puts.push(changes);
        if (offline) pending.push(...changes);
        else write(changes, "me");
      },
    },
    local: async (id) => local[id],
    apply: async (id, s) => {
      applied.push([id, s]);
      local[id] = s;
    },
    dir: join(dir, "home-sources-sync"),
  });
}
const open = () => bridge.gate("V1");
const settled = () => bridge.arrived([]);
const putData = () => puts.flat().map((c) => [c.id, c.data]);
/** A choice made here: the local file changes, then the host tells the bridge. */
async function choose(id: SourceId, s: SyncedSource, how: "changed" | "added" = "changed") {
  local[id] = s;
  await bridge.changed(id, how);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "home-sources-bridge-"));
  vault = [];
  puts = [];
  applied = [];
  pending = [];
  n = 0;
  syncVault = "V1";
  unready = false;
  offline = false;
  local = { "meteo-ressac": { place: PARIS }, flux: { feeds: [] } };
  bridge = make();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

it("puts nothing while the gate is shut", async () => {
  await choose("meteo-ressac", { place: LYON });
  await bridge.gate(null);
  expect(puts).toEqual([]);
});

it("link without a vault record puts this device's settings, never an empty default", async () => {
  await open();
  expect(putData()).toEqual([["meteo-ressac", { place: PARIS }]]);
  expect(applied).toEqual([]);
  await open();
  expect(puts).toHaveLength(1); // already there
});

it("link with a vault record applies it here and puts nothing back", async () => {
  fromOther("meteo-ressac", { place: LYON });
  fromOther("flux", { feeds: [FEED] });
  await open();
  expect(applied).toEqual([
    ["meteo-ressac", { place: LYON }],
    ["flux", { feeds: [FEED] }],
  ]);
  expect(puts).toEqual([]);
});

it("a change after the link is put; the same settings again are not", async () => {
  await open();
  puts = [];
  await choose("flux", { feeds: [FEED] }, "added");
  expect(putData()).toEqual([["flux", { feeds: [FEED] }]]);
  await bridge.changed("flux");
  expect(puts).toHaveLength(1);
  // Removing every feed one by one goes out too: it is a choice, not a default.
  await choose("flux", { feeds: [] });
  expect(putData()).toEqual([["flux", { feeds: [FEED] }], ["flux", { feeds: [] }]]);
});

it("a newer record arriving is applied, never put back", async () => {
  await open();
  puts = [];
  await bridge.arrived([fromOther("meteo-ressac", { place: LYON })]);
  expect(applied).toEqual([["meteo-ressac", { place: LYON }]]);
  expect(local["meteo-ressac"]).toEqual({ place: LYON });
  await open();
  expect(puts).toEqual([]);
  expect(applied).toHaveLength(1);
});

it("this device's own record arriving is ignored", async () => {
  await open();
  local["meteo-ressac"] = { place: LYON };
  // Its own older put, seen again: it must not undo the newer local file.
  await bridge.arrived([{ kind: HOME_SOURCE_KIND, id: "meteo-ressac", v: { c: 1, d: "me" }, data: { place: PARIS } }]);
  expect(applied).toEqual([]);
});

it("an invalid vault record is skipped, never applied nor overwritten by a link or a refresh", async () => {
  fromOther("meteo-ressac", { place: { ...LYON, latitude: 500 } });
  await open();
  expect(applied).toEqual([]);
  expect(puts).toEqual([]);
  await bridge.arrived([fromOther("flux", { feeds: [{ url: "javascript:alert(1)", title: "x" }] })]);
  local.flux = { feeds: [FEED] };
  await open();
  expect(applied).toEqual([]);
  expect(puts).toEqual([]);
});

it("a later refresh never repairs the vault from the file: only a choice made here goes out", async () => {
  await open();
  puts = [];
  local["meteo-ressac"] = { place: LYON }; // changed without a choice told (another path, an old run)
  await open();
  expect(puts).toEqual([]);
  // Another device's later record still comes in.
  fromOther("flux", { feeds: [FEED] });
  await open();
  expect(applied).toEqual([["flux", { feeds: [FEED] }]]);
});

it("arrivals before the first link wait for it; the link is remembered across restarts", async () => {
  await bridge.arrived([fromOther("meteo-ressac", { place: LYON })]);
  expect(applied).toEqual([]); // not linked yet
  await open();
  expect(applied).toEqual([["meteo-ressac", { place: LYON }]]);
  // Restarted on the same vault: not a first link, so this device's own record is not applied over its file.
  write([{ kind: HOME_SOURCE_KIND, id: "meteo-ressac", data: { place: PARIS } }], "me");
  bridge = make();
  applied = [];
  await open();
  expect(applied).toEqual([]);
  expect(puts).toEqual([]);
});

it("Flux removed here: neither put nor applied, across restarts, until a feed is added again", async () => {
  await open();
  await choose("flux", { feeds: [FEED] }, "added");
  puts = [];
  local.flux = { feeds: [] };
  await bridge.changed("flux", "removed");
  expect(puts).toEqual([]); // the other devices keep their feeds
  await bridge.arrived([fromOther("flux", { feeds: [OTHER_FEED] })]);
  bridge = make();
  await open();
  await bridge.changed("flux"); // a stray change while removed
  expect(applied).toEqual([]);
  expect(puts).toEqual([]);
  // A feed added again: a normal choice, last change wins.
  await choose("flux", { feeds: [FEED] }, "added");
  expect(putData()).toEqual([["flux", { feeds: [FEED] }]]);
  await bridge.arrived([fromOther("flux", { feeds: [OTHER_FEED] })]);
  expect(applied).toEqual([["flux", { feeds: [OTHER_FEED] }]]);
});

it("a pending local choice wins over an older one arriving: both devices end on it", async () => {
  await open();
  offline = true;
  // B (this device) picks Lyon offline: it waits in the engine.
  await choose("meteo-ressac", { place: LYON });
  // A's Paris arrives meanwhile (read before B's pending went out).
  await bridge.arrived([fromOther("meteo-ressac", { place: PARIS })]);
  expect(applied).toEqual([]);
  expect(local["meteo-ressac"]).toEqual({ place: LYON });
  flush();
  // Lyon went out above A's version: A takes it.
  expect(vault.find((r) => r.id === "meteo-ressac")).toMatchObject({ v: { d: "me" }, data: { place: LYON } });
});

it("a choice made while the engine loads goes out once it is ready, to the vault already linked only", async () => {
  await open();
  puts = [];
  unready = true;
  await choose("meteo-ressac", { place: LYON });
  expect(puts).toEqual([]);
  // Kept across a restart too.
  bridge = make();
  await open(); // the chrome's gate at launch, the engine still loading
  expect(puts).toEqual([]);
  unready = false;
  await bridge.retry();
  expect(putData()).toEqual([["meteo-ressac", { place: LYON }]]);
  // Another vault when the engine is ready: dropped, that link's rule applies.
  puts = [];
  unready = true;
  await choose("flux", { feeds: [FEED] }, "added");
  unready = false;
  syncVault = "V2";
  await bridge.retry();
  expect(puts).toEqual([]);
});

it("a choice put on the gate's refresh is not undone by the older foreign record read before the put", async () => {
  fromOther("meteo-ressac", { place: PARIS });
  await open();
  unready = true;
  await choose("meteo-ressac", { place: LYON });
  // Another device's Paris lands while this device's Lyon waits for the engine.
  fromOther("meteo-ressac", { place: PARIS });
  unready = false;
  await open();
  expect(local["meteo-ressac"]).toEqual({ place: LYON });
  expect(vault.find((r) => r.id === "meteo-ressac")).toMatchObject({ v: { d: "me" }, data: { place: LYON } });
});

it("an arrival handled right after the pending choice is put does not undo it", async () => {
  await open();
  unready = true;
  await choose("meteo-ressac", { place: LYON });
  const paris = fromOther("meteo-ressac", { place: PARIS });
  unready = false;
  await bridge.arrived([paris]);
  expect(local["meteo-ressac"]).toEqual({ place: LYON });
  expect(vault.find((r) => r.id === "meteo-ressac")).toMatchObject({ v: { d: "me" }, data: { place: LYON } });
});

it("a gate opened while the engine loads: the first link runs once it is ready", async () => {
  fromOther("meteo-ressac", { place: LYON });
  unready = true;
  await open();
  expect(applied).toEqual([]);
  unready = false;
  await bridge.retry();
  expect(applied).toEqual([["meteo-ressac", { place: LYON }]]);
});
