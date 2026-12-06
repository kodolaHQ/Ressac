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

let dir: string;
let vault: SyncRecord[];
let puts: Change[][];
let local: Record<SourceId, SyncedSource>;
let applied: [SourceId, SyncedSource][];
let n: number;
let syncVault: string | null;
let bridge: ReturnType<typeof createHomeSourcesSync>;

function write(changes: Change[], device: string) {
  for (const c of changes) {
    vault = vault.filter((r) => r.kind !== c.kind || r.id !== c.id);
    vault.push({ kind: c.kind, id: c.id, v: { c: ++n, d: device }, data: c.data });
  }
}
/** Another device's record, written to the vault; returns it. */
function fromOther(id: SourceId, data: unknown): SyncRecord {
  write([{ kind: HOME_SOURCE_KIND, id, data }], "other");
  return vault.find((r) => r.id === id)!;
}
function make() {
  return createHomeSourcesSync({
    sync: {
      records: async (kinds) => (syncVault ? { vaultId: syncVault, self: "me", records: vault.filter((r) => kinds.includes(r.kind)) } : null),
      put: async (changes) => {
        puts.push(changes);
        write(changes, "me");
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

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "home-sources-bridge-"));
  vault = [];
  puts = [];
  applied = [];
  n = 0;
  syncVault = "V1";
  local = { "meteo-ressac": { place: PARIS }, flux: { feeds: [] } };
  bridge = make();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

it("puts nothing while the gate is shut", async () => {
  bridge.changed("meteo-ressac");
  await settled();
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
  local.flux = { feeds: [FEED] };
  bridge.changed("flux");
  await settled();
  expect(putData()).toEqual([["flux", { feeds: [FEED] }]]);
  bridge.changed("flux");
  await settled();
  expect(puts).toHaveLength(1);
  // Removing every feed goes out too: it is a change, not a default.
  local.flux = { feeds: [] };
  bridge.changed("flux");
  await settled();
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
  // Its own older put, seen again: it must not undo the newer local change.
  await bridge.arrived([{ kind: HOME_SOURCE_KIND, id: "meteo-ressac", v: { c: 1, d: "me" }, data: { place: PARIS } }]);
  expect(applied).toEqual([]);
});

it("an invalid record is skipped, at link and on arrival", async () => {
  fromOther("meteo-ressac", { place: { ...LYON, latitude: 500 } });
  await open();
  expect(applied).toEqual([]);
  expect(putData()).toEqual([["meteo-ressac", { place: PARIS }]]); // treated as absent
  await bridge.arrived([fromOther("flux", { feeds: [{ url: "javascript:alert(1)", title: "x" }] })]);
  expect(applied).toEqual([]);
});

it("arrivals before the first link wait for it; the link is remembered across restarts", async () => {
  await bridge.arrived([fromOther("meteo-ressac", { place: LYON })]);
  expect(applied).toEqual([]); // not linked yet
  await open();
  expect(applied).toEqual([["meteo-ressac", { place: LYON }]]);
  // Restarted, same vault: not a first link. A local change made meanwhile goes out instead of being overwritten by its own old record.
  write([{ kind: HOME_SOURCE_KIND, id: "meteo-ressac", data: { place: LYON } }], "me");
  local["meteo-ressac"] = { place: PARIS };
  bridge = make();
  applied = [];
  puts = [];
  await open();
  expect(applied).toEqual([]);
  expect(putData()).toEqual([["meteo-ressac", { place: PARIS }]]);
});
