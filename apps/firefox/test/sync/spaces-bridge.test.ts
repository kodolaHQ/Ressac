import { beforeEach, expect, it } from "vitest";
import { createSpacesSync } from "../../chrome/store/sync-spaces";
import { createStore, type Store } from "../../chrome/store/store";
import { initialState } from "../../core/state/initial-state";
import { FAVICON_MAX, type BrowserState } from "../../shared/model";
import type { Action } from "../../shared/api";
import type { SyncRecord } from "../../shared/sync";

type Change = { kind: string; id: string; del?: true; data?: Record<string, unknown> };
const v = { c: 1, d: "other" };
const rec = (kind: string, id: string, data: Record<string, unknown>): SyncRecord => ({ kind, id, v, data });
const spaceRec = (id: string, name: string, extra: Record<string, unknown> = {}) => rec("space", id, { name, icon: "🌊", aura: "lagon", profile: "default", order: "a1", ...extra });

let store: Store;
let host: { on: boolean; unready?: boolean; failPut?: boolean; fail: boolean; vault: SyncRecord[]; puts: Change[]; actions: Action[]; gate?: Promise<void> };
let sync: ReturnType<typeof createSpacesSync>;
let n = 0;

function setup(state: BrowserState) {
  store = createStore(state);
  host = { on: true, fail: false, vault: [], puts: [], actions: [] };
  const request = async (method: string, params?: unknown): Promise<unknown> => {
    if (host.fail) throw new Error("host gone");
    if (method === "sync.records" && host.unready) return "unready";
    if (method === "sync.records") {
      const [gate, answer] = [host.gate, host.on ? { vaultId: "V1", self: "me", records: structuredClone(host.vault) } : null];
      await gate;
      return answer;
    }
    if (method === "sync.put") {
      if (host.failPut) throw new Error("vault away");
      const changes = (params as { changes: Change[] }).changes;
      host.puts.push(...changes);
      for (const c of changes) host.vault = [...host.vault.filter((r) => r.kind !== c.kind || r.id !== c.id), { kind: c.kind, id: c.id, v, ...(c.del ? { del: true as const } : { data: c.data }) }];
      return null;
    }
    throw new Error(method);
  };
  sync = createSpacesSync({
    request,
    dispatch: (a) => {
      host.actions.push(a);
      store.dispatch(a, () => `g${++n}`);
    },
    state: () => store.state,
  });
  store.subscribe(sync.changed);
}

const fresh = () => initialState(() => `g${++n}`);
/** A device with a space of its own: renamed, so no longer a fresh install's. */
const owned = () => {
  const s = fresh();
  s.spaces[0]!.name = "Maison";
  return s;
};
const applied = () => host.actions.filter((a) => a.type === "applySyncedSpaces");
const rename = (id: string, name: string) => store.dispatch({ type: "updateSpace", id, name, icon: "🌊", private: false, profile: "default" });
const names = () => store.state.spaces.map((s) => s.name);

beforeEach(() => (n = 0));

it("an empty vault: links, and puts each local public item once", async () => {
  const s = owned();
  s.spaces.push({ ...s.spaces[0]!, id: "priv", name: "Secret", private: true });
  s.essentials = [{ id: "e1", url: "https://e.example/", title: "E", favicon: null }];
  setup(s);
  await sync.refresh();
  expect(store.state.syncLinked).toBe("V1");
  expect(host.puts.map((c) => `${c.kind}/${c.id}`).sort()).toEqual(["essential/e1", `space/${s.spaces[0]!.id}`]);
  expect(applied()).toEqual([]);
});

it("an untouched device takes the vault's spaces without asking, and puts nothing", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  expect(names()).toEqual(["Travail"]);
  expect(store.state.syncLinked).toBe("V1");
  expect(host.puts).toEqual([]);
});

it("Remplacer moves every dropped public space to the vault's first public space, where their tabs go", async () => {
  setup(owned());
  const a = store.state.spaces[0]!.id;
  store.dispatch({ type: "createSpace", name: "Perso", icon: "🏡", private: false, profile: "default" }, () => "perso");
  store.dispatch({ type: "createSpace", name: "Secret", icon: "🔒", private: true, profile: "default" }, () => "secret");
  host.vault = [spaceRec("s1", "Travail", { order: "a2" }), spaceRec("s0", "Maison", { order: "a1" })];
  await sync.refresh();
  await sync.choose("replace");
  const first = store.state.spaces.find((x) => !x.private)!.id;
  expect(store.state.spaceRemap).toEqual({ [a]: first, perso: first }); // the private space stays, untouched
  expect(store.state.spaces.some((x) => x.id === "secret")).toBe(true);
});

it("Remplacer with a vault holding no public space moves the dropped spaces to the one made for them", async () => {
  setup(owned());
  const a = store.state.spaces[0]!.id;
  host.vault = [rec("essential", "ve", { url: "https://e.test/", title: "E", favicon: null, site: null, order: "a1" })];
  await sync.refresh();
  await sync.choose("replace");
  const pub = store.state.spaces.filter((x) => !x.private);
  expect(pub).toHaveLength(1);
  expect(pub[0]!.id).not.toBe(a);
  expect(store.state.spaceRemap).toEqual({ [a]: pub[0]!.id });
  expect(store.state.windows[0]!.activeSpace).toBe(pub[0]!.id);
});

it("an untouched device's space moves to the vault's first public space, where its tabs go, for the host", async () => {
  setup(fresh());
  const mine = store.state.spaces[0]!.id;
  host.vault = [spaceRec("s1", "Travail", { order: "a2" }), spaceRec("s0", "Maison", { order: "a1" })];
  await sync.refresh();
  const first = store.state.spaces.find((s) => !s.private)!.id;
  expect(store.state.spaceRemap).toEqual({ [mine]: first });
  expect(store.state.windows[0]!.activeSpace).toBe(first);
});

it("a merge moves the untouched default space (an essential made it ask) to the vault's first public space", async () => {
  const s = fresh();
  s.essentials = [{ id: "e1", url: "https://e.test/", title: "E", favicon: null }];
  setup(s);
  const def = store.state.spaces[0]!.id;
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  await sync.choose("merge");
  expect(store.state.spaces.map((x) => x.id)).toEqual(["s1"]);
  expect(store.state.spaceRemap).toEqual({ [def]: "s1" });
});

it("a device with its own spaces is asked, and nothing is sent or changed", async () => {
  setup(owned());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  expect(store.state.syncSpacesChoice).toEqual({ spaces: 1, essentials: 0 });
  expect(store.state.syncLinked).toBe(null);
  expect(host.puts).toEqual([]);
  expect(applied()).toEqual([]);
});

it("records arrived before the link are held, and replace includes them", async () => {
  setup(owned());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  sync.arrived([spaceRec("s2", "Loisirs", { order: "a2" })]);
  expect(applied()).toEqual([]);
  await sync.choose("replace");
  expect(names()).toEqual(["Travail", "Loisirs"]);
  expect(store.state.syncLinked).toBe("V1");
  expect(store.state.syncSpacesChoice).toBe(null);
  expect(host.puts).toEqual([]);
});

it("merge keeps both sets and sends this device's space", async () => {
  setup(owned());
  const mine = store.state.spaces[0]!.id;
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  await sync.choose("merge");
  expect(names().sort()).toEqual(["Maison", "Travail"]);
  expect(host.puts.map((c) => `${c.kind}/${c.id}`)).toEqual([`space/${mine}`]);
  expect(store.state.syncLinked).toBe("V1");
  expect(store.state.syncSpacesChoice).toBe(null);
});

it("a merge into a vault space of the same name keeps the move for the host; a merge without one keeps none", async () => {
  setup(owned());
  const mine = store.state.spaces[0]!.id;
  host.vault = [spaceRec("s1", " maison ")];
  await sync.refresh();
  await sync.choose("merge");
  expect(store.state.spaceRemap).toEqual({ [mine]: "s1" });
  // The host hears it with the conversations' gate, from the start and on each change.
  (globalThis as { ChromeUtils?: unknown }).ChromeUtils ??= { importESModule: () => ({}) };
  const { sendMirror } = await import("../../chrome/agent/bridge");
  const sent: [string, unknown][] = [];
  sendMirror(store, { active: () => null } as unknown as Parameters<typeof sendMirror>[1], (m, p) => void sent.push([m, p]));
  expect(sent.find(([m]) => m === "syncChatsGate")![1]).toMatchObject({ vaultId: "V1", spaces: ["s1"], remap: { [mine]: "s1" } });


  setup(owned());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  await sync.choose("merge");
  expect(store.state.spaceRemap).toBeUndefined();
});

it("once linked, a pin puts one pinned record, and an applied change puts nothing", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  const w = store.state.windows[0]!.id;
  store.dispatch({ type: "openTab", windowId: w, url: "https://a.example/" }, () => "t1");
  host.puts = [];
  store.dispatch({ type: "pinTab", id: "t1" }, () => "pin1");
  expect(host.puts).toEqual([{ kind: "pinned", id: "pin1", data: expect.objectContaining({ space: "s1", url: "https://a.example/", folder: null }) }]);
  host.puts = [];
  sync.arrived([spaceRec("s2", "Loisirs", { order: "a2" })]);
  expect(names()).toEqual(["Travail", "Loisirs"]);
  expect(host.puts).toEqual([]);
});

it("a linked refresh applies the vault and never deletes from it", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  // Another device adds a space this one never heard of (its sync.apply was missed).
  host.vault.push(spaceRec("s2", "Loisirs", { order: "a2" }));
  host.puts = [];
  await sync.refresh();
  expect(names()).toEqual(["Travail", "Loisirs"]);
  expect(host.puts).toEqual([]);
});

it("sync off clears the link and unticks the passwords box", async () => {
  setup({ ...fresh(), syncLinked: "V1", syncSecrets: true });
  host.on = false;
  await sync.refresh();
  expect(store.state.syncLinked).toBe(null);
  expect(store.state.syncSecrets).toBe(false);
});

it("a failing host is never thrown out, keeps the link, and a failed put is sent again with the next change", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  host.fail = true;
  await sync.refresh();
  expect(store.state.syncLinked).toBe("V1");
  await sync.choose("merge");
  rename("s1", "Atelier");
  await new Promise((r) => setTimeout(r));
  host.fail = false;
  host.puts = [];
  const w = store.state.windows[0]!.id;
  store.dispatch({ type: "openTab", windowId: w, url: "https://a.example/" }, () => "t1");
  store.dispatch({ type: "pinTab", id: "t1" }, () => "pin1");
  expect(host.puts.map((c) => `${c.kind}/${c.id}`).sort()).toEqual(["pinned/pin1", "space/s1"]);
  expect(host.puts.find((c) => c.kind === "space")?.data?.name).toBe("Atelier");
});

it("a failed put is sent again by the next refresh instead of being undone", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  host.fail = true;
  rename("s1", "Atelier");
  await new Promise((r) => setTimeout(r));
  host.fail = false;
  await sync.refresh();
  expect(names()).toEqual(["Atelier"]);
  expect(host.vault.find((r) => r.id === "s1")?.data).toMatchObject({ name: "Atelier" });
});

it("a pinned tab whose space has not arrived is not deleted from the vault", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  sync.arrived([rec("pinned", "p9", { space: "s9", url: "https://p.example/", title: "P", favicon: null, folder: null, order: "a1" })]);
  rename("s1", "Atelier");
  expect(host.puts.filter((c) => c.del)).toEqual([]);
});

it("a local item put but not yet in the vault survives an arrival", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  const w = store.state.windows[0]!.id;
  store.dispatch({ type: "openTab", windowId: w, url: "https://a.example/" }, () => "t1");
  store.dispatch({ type: "pinTab", id: "t1" }, () => "pin1");
  // The put is still on its way when another device's change arrives.
  host.vault = [spaceRec("s1", "Travail")];
  sync.arrived([spaceRec("s2", "Loisirs", { order: "a2" })]);
  expect(store.state.spaces[0]!.pinned.map((p) => p.id)).toEqual(["pin1"]);
});

it("another device's bad favicon, site, aura or profile is cleaned, and the other records still apply", async () => {
  setup(fresh());
  host.vault = [
    spaceRec("s1", "Travail", { aura: "rouge", profile: "agent" }),
    rec("pinned", "p1", { space: "s1", url: "https://p.example/", title: "P", favicon: "x".repeat(FAVICON_MAX + 1), folder: null, order: "a1" }),
    rec("essential", "e1", { url: "https://e.example/", title: "E", favicon: null, site: "../../etc", order: "a1" }),
    rec("essential", "e2", { url: "https://f.example/", title: "F", favicon: "data:x", site: null, order: "a2" }),
  ];
  await sync.refresh();
  const s = store.state.spaces[0]!;
  expect(s).toMatchObject({ id: "s1", aura: "aube", profile: "default" });
  expect(s.pinned[0]).toMatchObject({ id: "p1", favicon: null });
  expect(store.state.essentials).toEqual([{ id: "e1", url: "https://e.example/", title: "E", favicon: null }, { id: "e2", url: "https://f.example/", title: "F", favicon: "data:x" }]);
});

it("a site app's profile from another device is the default profile", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail", { profile: "site-mail" })];
  await sync.refresh();
  expect(store.state.spaces[0]).toMatchObject({ id: "s1", profile: "default" });
});

/** Addresses no web or internal page has: loaded with the system principal, they never reach the store. */
const unsafe = ["javascript:alert(1)", "file:///etc/passwd", "chrome://browser/content/browser.xhtml", "about:config", "data:text/html,x", "moz-extension://x/"];
const unsafeRecords = () => [
  ...unsafe.map((url, i) => rec("pinned", `bad${i}`, { space: "s1", url, title: "X", favicon: null, folder: null, order: `b${i}` })),
  ...unsafe.map((url, i) => rec("essential", `ebad${i}`, { url, title: "X", favicon: null, order: `b${i}` })),
];

it("pinned tabs and essentials from another device hold only web or internal pages; the others never reach the store, nor are deleted from the vault", async () => {
  setup(fresh());
  host.vault = [
    spaceRec("s1", "Travail"),
    rec("pinned", "p1", { space: "s1", url: "https://p.example/", title: "P", favicon: null, folder: null, order: "a1" }),
    rec("pinned", "p2", { space: "s1", url: "ressac://settings", title: "R", favicon: null, folder: null, order: "a2" }),
    rec("essential", "e1", { url: "HTTPS://e.example/", title: "E", favicon: null, order: "a1" }),
    ...unsafeRecords(),
  ];
  await sync.refresh();
  expect(store.state.spaces[0]!.pinned.map((p) => p.id)).toEqual(["p1", "p2"]);
  expect(store.state.essentials.map((e) => e.id)).toEqual(["e1"]);
  sync.arrived([rec("pinned", "late", { space: "s1", url: "javascript:alert(2)", title: "X", favicon: null, folder: null, order: "c1" })]);
  expect(store.state.spaces[0]!.pinned.map((p) => p.id)).toEqual(["p1", "p2"]);
  // A local edit then: never a deletion of what was dropped.
  rename("s1", "Atelier");
  store.dispatch({ type: "removeEssential", favoriteId: "e1" });
  expect(host.puts.filter((c) => c.del).map((c) => c.id)).toEqual(["e1"]);
});

it("a merge never writes back over the vault what the sanitizer dropped or rewrote", async () => {
  setup(owned());
  host.vault = [spaceRec("s1", "Travail", { aura: "rouge" }), ...unsafeRecords()];
  await sync.refresh();
  await sync.choose("merge");
  expect(store.state.essentials).toEqual([]);
  expect(host.puts.filter((c) => c.del)).toEqual([]);
  expect(host.puts.some((c) => c.id === "s1")).toBe(false);
  expect(host.puts.length).toBeGreaterThan(0);
});

it("an overtaken refresh answer is dropped", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  let release!: () => void;
  host.gate = new Promise((r) => (release = r));
  const first = sync.refresh();
  host.gate = undefined;
  host.vault = [spaceRec("s1", "Travail"), spaceRec("s2", "Loisirs", { order: "a2" })];
  await sync.refresh();
  release();
  await first;
  expect(names()).toEqual(["Travail", "Loisirs"]);
});

it("an arrival during a refresh is kept over the refresh's older answer", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  let release!: () => void;
  host.gate = new Promise((r) => (release = r));
  const reading = sync.refresh();
  host.gate = undefined;
  sync.arrived([spaceRec("s2", "Loisirs", { order: "a2" })]);
  release();
  await reading;
  expect(names()).toEqual(["Travail", "Loisirs"]);
});

const settle = () => new Promise((r) => setTimeout(r));
const pinned = (id: string, space: string, extra: Record<string, unknown> = {}) => rec("pinned", id, { space, url: `https://${id}.example/`, title: id, favicon: null, folder: null, order: "a1", ...extra });

it("a failed put is not undone by the next arrival: it is sent again first", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  host.fail = true;
  rename("s1", "Atelier");
  await settle();
  host.fail = false;
  host.puts = [];
  sync.arrived([spaceRec("s2", "Loisirs", { order: "a2" })]);
  expect(names()).toEqual(["Atelier", "Loisirs"]);
  // Only the field changed here.
  expect(host.puts).toEqual([{ kind: "space", id: "s1", data: { name: "Atelier" } }]);
});

it("a vault not readable now (not on, not read yet) keeps the link and asks nothing", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  host.unready = true;
  await sync.refresh();
  expect(store.state.syncLinked).toBe("V1");
  expect(store.state.syncSpacesChoice).toBe(null);
  expect(names()).toEqual(["Travail"]);
  // Still following: the map was kept.
  sync.arrived([spaceRec("s2", "Loisirs", { order: "a2" })]);
  expect(names()).toEqual(["Travail", "Loisirs"]);
});

it("a change made before the vault is read is sent by the first refresh, not undone", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  // A restart: same saved state, a new bridge with nothing read yet.
  const saved = store.state;
  setup(saved);
  host.vault = [spaceRec("s1", "Travail"), spaceRec("s2", "Loisirs", { order: "a2" })];
  rename("s1", "Atelier");
  expect(host.puts).toEqual([]);
  await sync.refresh();
  expect(host.puts).toEqual([{ kind: "space", id: "s1", data: { name: "Atelier" } }]);
  expect(names()).toEqual(["Atelier", "Loisirs"]);
});

it("what the sanitizer rewrote is never written back over the vault", async () => {
  setup(fresh());
  host.vault = [spaceRec("s1", "Travail", { aura: "rouge" }), pinned("p1", "s1", { folder: "f-later" })];
  await sync.refresh();
  expect(store.state.spaces[0]).toMatchObject({ aura: "aube" });
  rename("s1", "Atelier");
  const w = store.state.windows[0]!.id;
  store.dispatch({ type: "openTab", windowId: w, url: "https://a.example/" }, () => "t1");
  store.dispatch({ type: "pinTab", id: "t1" }, () => "pin1");
  expect(host.puts.find((c) => c.id === "s1")).toEqual({ kind: "space", id: "s1", data: { name: "Atelier" } });
  expect(host.puts.some((c) => c.id === "p1")).toBe(false);
});

it("a failed first push is sent again, and the vault's emptiness never wipes this device", async () => {
  setup(owned());
  const mine = store.state.spaces[0]!.id;
  host.failPut = true;
  await sync.refresh();
  expect(store.state.syncLinked).toBe("V1");
  await settle();
  host.failPut = false;
  host.puts = [];
  await sync.refresh();
  expect(names()).toEqual(["Maison"]);
  expect(host.puts.map((c) => `${c.kind}/${c.id}`)).toEqual([`space/${mine}`]);
});

it("choose refuses anything but merge or replace", async () => {
  setup(owned());
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  await expect(sync.choose("Replace" as never)).rejects.toThrow();
  expect(store.state.syncLinked).toBe(null);
  expect(names()).toEqual(["Maison"]);
});

it("a failed merge put retries only what the merge changed, never over another device's later edit", async () => {
  setup(owned());
  const mine = store.state.spaces[0]!.id;
  host.vault = [spaceRec("s1", "Travail")];
  await sync.refresh();
  host.failPut = true;
  await sync.choose("merge");
  await settle();
  host.failPut = false;
  host.puts = [];
  sync.arrived([spaceRec("s1", "Bureau")]);
  expect(names().sort()).toEqual(["Bureau", "Maison"]);
  expect(host.puts.map((c) => `${c.kind}/${c.id}`)).toEqual([`space/${mine}`]);
});

it("merge never deletes a pinned tab whose space has not arrived", async () => {
  setup(owned());
  host.vault = [spaceRec("s1", "Travail"), pinned("p9", "s9")];
  await sync.refresh();
  await sync.choose("merge");
  expect(host.puts.filter((c) => c.del)).toEqual([]);
});
