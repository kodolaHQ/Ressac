import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { VISITS_EVERY_MS, createHistorySync } from "../../host/sync-history";
import { History, IMPORTED_SPACE } from "../../core/history";
import { visitRecordId, type VisitData } from "../../core/sync/history";
import type { Change } from "../../core/sync/spaces";
import type { SyncRecord } from "../../shared/sync";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const MIN = 60_000;
const iso = (t: number) => new Date(t).toISOString();

let dir: string;
let h: History;
let vault: SyncRecord[];
let puts: Change[][];
let timers: { f: () => void; ms: number }[];
let n: number;
let bridge: ReturnType<typeof createHistorySync>;
/** The vault sync is on with (null: sync off). */
let syncVault: string | null;
let failPut: boolean;
/** The engine's state is still loading. */
let unready: boolean;

function write(changes: Change[], device: string) {
  for (const c of changes) {
    vault = vault.filter((r) => r.kind !== c.kind || r.id !== c.id);
    vault.push({ kind: c.kind, id: c.id, v: { c: ++n, d: device }, ...(c.del ? { del: true as const } : { data: c.data }) });
  }
}
const visit = (url: string, spaceId = "pub", extra: Partial<VisitData> = {}): VisitData => ({ url, spaceId, title: "T", lastVisit: iso(NOW - MIN), visits: 1, ...extra });
/** Another device's visit, written to the vault; returns its record. */
function fromOther(d: unknown, id = visitRecordId("other", (d as VisitData).spaceId, (d as VisitData).url)): SyncRecord {
  write([{ kind: "visit", id, data: d }], "other");
  return vault.find((r) => r.id === id)!;
}
const note = (url: string, spaceId = "pub", t = NOW - MIN, extra: { private?: boolean; byAgent?: boolean } = {}) =>
  h.note({ url, spaceId, title: "T", private: false, byAgent: false, date: new Date(t), ...extra });
const putKeys = () => puts.flat().map((c) => `${c.kind}/${c.id}${c.del ? " del" : ""}`);
const urls = () => h.recents().map((v) => v.url).sort();
const open = (spaces = ["pub"]) => bridge.gate({ vaultId: "V1", spaces });
const settled = () => bridge.arrived([]);
async function tick() {
  for (const t of timers.splice(0)) t.f();
  await settled();
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "history-bridge-"));
  h = new History(join(dir, "history.sqlite"));
  vault = [];
  puts = [];
  timers = [];
  n = 0;
  syncVault = "V1";
  failPut = false;
  unready = false;
  bridge = make();
});
/** A bridge over this test's fake vault and history; a second call is the host started again. */
function make() {
  return createHistorySync({
    sync: {
      records: async (kinds) =>
        unready ? "unready" : syncVault ? { vaultId: syncVault, self: "me", records: vault.filter((r) => kinds.includes(r.kind)) } : null,
      put: async (changes) => {
        if (failPut) throw new Error("disk full");
        puts.push(changes);
        write(changes, "me");
      },
    },
    history: () => h,
    dir: join(dir, "history-sync"),
    now: () => NOW,
    setTimer: ((f: () => void, ms: number) => timers.push({ f, ms })) as unknown as typeof setTimeout,
  });
}
afterEach(async () => {
  h.close();
  await rm(dir, { recursive: true, force: true });
});

it("puts nothing while the gate is shut; its opening puts this device's public visits once", async () => {
  note("https://a.fr/");
  note("https://secret.fr/", "priv");
  note("https://hidden.fr/", "pub", NOW - MIN, { private: true });
  note("https://agent.fr/", "pub", NOW - MIN, { byAgent: true });
  h.importVisits([{ url: "https://imported.fr/", title: "I", date: new Date(NOW - MIN) }]);
  bridge.touched("https://a.fr/", "pub");
  await tick();
  expect(puts).toEqual([]);
  await open();
  expect(putKeys()).toEqual([`visit/${visitRecordId("me", "pub", "https://a.fr/")}`]);
  expect(putKeys().join()).not.toContain(visitRecordId("me", IMPORTED_SPACE, "https://imported.fr/"));
  await open();
  expect(puts).toHaveLength(1); // the vault already holds it
});

it("batches the visits of one window into one put", async () => {
  await open();
  for (const u of ["https://a.fr/", "https://b.fr/", "https://c.fr/"]) {
    note(u);
    bridge.touched(u, "pub");
  }
  expect(timers.map((t) => t.ms)).toEqual([VISITS_EVERY_MS]);
  await settled();
  expect(puts).toEqual([]);
  await tick();
  expect(puts).toHaveLength(1);
  expect(puts[0]).toHaveLength(3);
});

it("installs another device's visits of public spaces only, and those of a space once it becomes public", async () => {
  fromOther(visit("https://pub.fr/"));
  fromOther(visit("https://later.fr/", "s2"));
  await open();
  expect(urls()).toEqual(["https://pub.fr/"]);
  expect(h.search("pub.fr").map((v) => v.url)).toEqual(["https://pub.fr/"]);
  await bridge.arrived([fromOther(visit("https://new.fr/")), fromOther(visit("https://other-space.fr/", "s3"))]);
  expect(urls()).toEqual(["https://new.fr/", "https://pub.fr/"]);
  await open(["pub", "s2"]);
  expect(urls()).toEqual(["https://later.fr/", "https://new.fr/", "https://pub.fr/"]);
});

it("a space made private: this device's records of it tombstoned, the received ones gone", async () => {
  note("https://mine.fr/", "s2");
  fromOther(visit("https://theirs.fr/", "s2"));
  await open(["pub", "s2"]);
  expect(urls()).toEqual(["https://mine.fr/", "https://theirs.fr/"]);
  await open(["pub"]);
  expect(putKeys()).toContain(`visit/${visitRecordId("me", "s2", "https://mine.fr/")} del`);
  expect(urls()).toEqual(["https://mine.fr/"]);
});

it("a clear made elsewhere erases the rows of its period here, even never put, and keeps later ones", async () => {
  const T = NOW - 10 * MIN;
  await open();
  note("https://before.fr/", "pub", T);
  note("https://after.fr/", "pub", T + 2 * MIN);
  bridge.touched("https://before.fr/", "pub");
  bridge.touched("https://after.fr/", "pub");
  write([{ kind: "history-clear", id: "c1", data: { from: iso(T - 60 * MIN), at: iso(T + MIN) } }], "other");
  await bridge.arrived(vault.filter((r) => r.kind === "history-clear"));
  expect(urls()).toEqual(["https://after.fr/"]);
  await tick();
  expect(putKeys()).toEqual([`visit/${visitRecordId("me", "pub", "https://after.fr/")}`]);
});

it("a clear made here goes out at once and takes this device's records of the erased rows with it", async () => {
  note("https://a.fr/", "pub", NOW - 5 * MIN);
  fromOther(visit("https://theirs.fr/", "pub", { lastVisit: iso(NOW - 3 * MIN) }));
  await open();
  puts = [];
  const from = new Date(NOW - 30 * MIN);
  h.erase(from);
  await bridge.cleared(from);
  const clear = puts.flat().find((c) => c.kind === "history-clear")!;
  expect(clear.data).toEqual({ from: from.toISOString(), at: iso(NOW) });
  expect(putKeys()).toContain(`visit/${visitRecordId("me", "pub", "https://a.fr/")} del`);
  // The other device has not applied it yet: its cleared visit is not installed again.
  await open();
  expect(urls()).toEqual([]);
});

const clearPuts = () => puts.flat().filter((c) => c.kind === "history-clear");

it("a clear made while not linked to any vault stays local: never put on a later first link", async () => {
  syncVault = null;
  await bridge.cleared(null);
  syncVault = "V1";
  await open();
  await open();
  expect(clearPuts()).toEqual([]);
});

it("a clear made while linked but with the gate shut (a merge choice pending) goes out when it opens, once", async () => {
  await open();
  await bridge.gate({ vaultId: null, spaces: [] });
  await bridge.cleared(null);
  expect(puts).toEqual([]);
  await open();
  expect(clearPuts()).toHaveLength(1);
  await open();
  expect(clearPuts()).toHaveLength(1);
});

it("a first link marks the vault's clears applied without erasing this device's visits", async () => {
  note("https://mine.fr/", "pub", NOW - 40 * 24 * 60 * MIN);
  write([{ kind: "history-clear", id: "old", data: { from: null, at: iso(NOW - 30 * 24 * 60 * MIN) } }], "other");
  await open();
  expect(urls()).toEqual(["https://mine.fr/"]);
  expect(putKeys()).toEqual([`visit/${visitRecordId("me", "pub", "https://mine.fr/")}`]);
  await open();
  expect(urls()).toEqual(["https://mine.fr/"]);
});

it("an already linked device applies the clears it missed while offline", async () => {
  await open();
  note("https://mine.fr/", "pub", NOW - 5 * MIN);
  write([{ kind: "history-clear", id: "missed", data: { from: null, at: iso(NOW - MIN) } }], "other");
  await bridge.refresh();
  expect(urls()).toEqual([]);
});

it("a failed put keeps its marks for the next window", async () => {
  await open();
  note("https://a.fr/");
  bridge.touched("https://a.fr/", "pub");
  failPut = true;
  await tick();
  failPut = false;
  expect(timers).toHaveLength(1); // armed again for the restored marks
  await tick();
  expect(putKeys()).toEqual([`visit/${visitRecordId("me", "pub", "https://a.fr/")}`]);
});

it("skips another device's malformed visit and installs the valid one beside it", async () => {
  await open();
  await bridge.arrived([
    fromOther({ url: "javascript:alert(1)", spaceId: "pub", title: "x", lastVisit: iso(NOW), visits: 1 }, "other:" + "0".repeat(32)),
    fromOther({ ...visit("https://bad-date.fr/"), lastVisit: "never" }, "other:" + "1".repeat(32)),
    fromOther(visit("https://ok.fr/")),
  ]);
  expect(urls()).toEqual(["https://ok.fr/"]);
});

it("a refresh after the history closed (quitting) tombstones nothing", async () => {
  note("https://a.fr/");
  await open();
  h.close();
  await bridge.refresh();
  expect(puts).toHaveLength(1);
});

it("a clear made right after launch, while the engine's state loads, still goes out", async () => {
  await open();
  bridge = make(); // launched again
  timers = [];
  unready = true;
  await bridge.cleared(null);
  unready = false;
  await tick(); // the retry asks the vault again
  await open();
  expect(clearPuts()).toHaveLength(1);
});

it("a clear made just before a quit goes out at the next launch, and the period's synced visits never come back", async () => {
  fromOther(visit("https://theirs.fr/"));
  await open();
  unready = true;
  await bridge.cleared(null);
  bridge = make(); // restarted before the vault was known
  unready = false;
  await settled();
  await open();
  expect(clearPuts()).toHaveLength(1);
  expect(urls()).toEqual([]);
});

it("ignores dates more than a day ahead: a visit is not installed, a clear neither erases nor hides", async () => {
  const later = iso(NOW + 2 * 24 * 60 * MIN);
  note("https://mine.fr/");
  await open();
  const ok = fromOther(visit("https://ok.fr/"));
  write([{ kind: "history-clear", id: "c2099", data: { from: null, at: later } }], "other");
  await bridge.arrived([ok, ...vault.filter((r) => r.kind === "history-clear"), fromOther(visit("https://future.fr/", "pub", { lastVisit: later }))]);
  expect(urls()).toEqual(["https://mine.fr/", "https://ok.fr/"]);
  await bridge.refresh();
  expect(urls()).toEqual(["https://mine.fr/", "https://ok.fr/"]);
});

it("touches nothing while no vault is linked: no batch timer", () => {
  bridge.touched("https://a.fr/", "pub");
  expect(timers).toEqual([]);
});

it("a clear made before this device ever linked, the engine unready, never goes to a vault joined later; no retry left", async () => {
  unready = true;
  await bridge.cleared(null);
  expect(timers).toEqual([]);
  unready = false;
  syncVault = "V2";
  await bridge.gate({ vaultId: "V2", spaces: ["pub"] });
  expect(clearPuts()).toEqual([]);
  expect(timers).toEqual([]);
});

it("a clear made while unready on a linked device stays local if the state comes back on another vault", async () => {
  await open();
  await bridge.gate({ vaultId: null, spaces: [] });
  unready = true;
  await bridge.cleared(null);
  unready = false;
  syncVault = "V2";
  await tick();
  await bridge.gate({ vaultId: "V2", spaces: ["pub"] });
  expect(clearPuts()).toEqual([]);
  expect(timers).toEqual([]);
});

it("a clear made at once after launch keeps the older clears on disk", async () => {
  const sub = join(dir, "history-sync");
  await mkdir(sub, { recursive: true });
  await writeFile(join(sub, "clears.json"), JSON.stringify([{ id: "older", from: null, at: iso(NOW - MIN), vaultId: "V1" }]));
  bridge = make();
  const done = bridge.cleared(null);
  // What is on disk when cleared() returns (its queued step may then rewrite the file).
  const ids = (JSON.parse(readFileSync(join(sub, "clears.json"), "utf8")) as { id: string }[]).map((c) => c.id);
  await done;
  expect(ids).toHaveLength(2);
  expect(ids).toContain("older");
});
