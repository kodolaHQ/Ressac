import { beforeEach, describe, expect, it } from "vitest";
import { apply } from "../../core/state/actions";
import { initialState } from "../../core/state/initial-state";
import { diff, fromRecords, mergeLocal, toRecords, untouched, type Vault } from "../../core/sync/spaces";
import type { BrowserState, Favorite, Space } from "../../shared/model";

let n = 0;
const genId = () => `g${++n}`;
let st: BrowserState;
beforeEach(() => {
  n = 0;
  st = initialState(genId);
});

const fav = (id: string, url: string, extra: Partial<Favorite> = {}): Favorite => ({ id, url, title: id, favicon: null, ...extra });
const space = (id: string, name: string, extra: Partial<Space> = {}): Space => ({ id, name, icon: "x", pinned: [], folders: [], private: false, profile: "default", aura: "aube", ...extra });
const vaultOf = (records: Map<string, Record<string, unknown>>): Vault => new Map([...records].map(([k, data]) => [k, { data }]));

/** Two public spaces and a private one, with folders, pinned tabs and essentials. */
function populated(): BrowserState {
  const s = structuredClone(st);
  s.spaces[0]!.pinned = [fav("p1", "https://1.example/"), fav("p2", "https://2.example/", { folder: "f1" }), fav("p3", "https://3.example/")];
  s.spaces[0]!.folders = [{ id: "f1", name: "Dossier", collapsed: true }];
  s.spaces.push(space("priv", "Secret", { private: true, pinned: [fav("pp", "https://secret.example/", { folder: "pf" })], folders: [{ id: "pf", name: "X", collapsed: false }] }));
  s.spaces.push(space("work", "Travail", { pinned: [fav("w1", "https://w.example/")] }));
  s.essentials = [fav("e1", "https://e1.example/", { site: "app", keepLoaded: true }), fav("e2", "https://e2.example/")];
  return s;
}

describe("toRecords", () => {
  it("leaves private spaces and their content out, writes explicit nulls, no per-device fields", () => {
    const r = toRecords(populated(), new Map());
    expect([...r.keys()].sort()).toEqual(["essential/e1", "essential/e2", "folder/f1", "pinned/p1", "pinned/p2", "pinned/p3", "pinned/w1", "space/g1", "space/work"]);
    expect(r.get("pinned/p1")).toMatchObject({ space: "g1", folder: null });
    expect(r.get("pinned/p2")).toMatchObject({ folder: "f1" });
    expect(r.get("essential/e2")).toMatchObject({ site: null });
    expect(r.get("essential/e1")).toEqual({ url: "https://e1.example/", title: "e1", favicon: null, site: "app", order: expect.any(String) });
    expect(r.get("folder/f1")).toEqual({ space: "g1", name: "Dossier", order: expect.any(String) });
    expect(r.get("space/g1")).toEqual({ name: "Perso", icon: "🏠", aura: "aube", profile: "default", order: expect.any(String) });
    const o = (k: string) => r.get(k)!.order as string;
    expect(o("pinned/p1") < o("pinned/p2") && o("pinned/p2") < o("pinned/p3")).toBe(true);
    expect(o("space/g1") < o("space/work")).toBe(true);
  });
});

describe("diff", () => {
  it("is empty against a vault holding the same records", () => {
    const s = populated();
    const v = vaultOf(toRecords(s, new Map()));
    expect(diff(toRecords(s, v), v)).toEqual([]);
  });
  it("moving one pinned tab gives exactly one put", () => {
    const s = populated();
    const v = vaultOf(toRecords(s, new Map()));
    const [p1, p2, p3] = s.spaces[0]!.pinned;
    s.spaces[0]!.pinned = [p2!, p3!, p1!];
    const changes = diff(toRecords(s, v), v);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: "pinned", id: "p1" });
  });
  it("deleting an essential gives one del", () => {
    const s = populated();
    const v = vaultOf(toRecords(s, new Map()));
    s.essentials = s.essentials.filter((e) => e.id !== "e2");
    expect(diff(toRecords(s, v), v)).toEqual([{ kind: "essential", id: "e2", del: true }]);
  });
  it("making a space private deletes it, its folders and its pinned tabs", () => {
    const s = populated();
    const v = vaultOf(toRecords(s, new Map()));
    s.spaces[0]!.private = true;
    const changes = diff(toRecords(s, v), v);
    expect(changes.map((c) => `${c.kind}/${c.id}/${c.del}`).sort()).toEqual(["folder/f1/true", "pinned/p1/true", "pinned/p2/true", "pinned/p3/true", "space/g1/true"]);
  });
  it("leaves tombstones and other kinds alone", () => {
    const v: Vault = new Map([["space/x", { del: true }], ["settings/x", { data: { a: 1 } }]]);
    expect(diff(new Map(), v)).toEqual([]);
  });
});

describe("fromRecords", () => {
  it("sorts by order key, keeps the local private space at its index and local per-device fields", () => {
    const s = structuredClone(st);
    s.spaces.push(space("priv", "Secret", { private: true }));
    s.spaces.push(space("A", "Old", { folders: [{ id: "fa", name: "F", collapsed: true }] }));
    s.essentials = [fav("e1", "https://e.example/", { keepLoaded: false })];
    const v: Vault = new Map([
      ["space/A", { data: { name: "A", icon: "a", aura: "aube", profile: "default", order: "V" } }],
      ["space/B", { data: { name: "B", icon: "b", aura: "aube", profile: "default", order: "F" } }],
      ["folder/fa", { data: { space: "A", name: "F2", order: "V" } }],
      ["pinned/pa", { data: { space: "A", url: "https://a.example/", title: "a", favicon: null, folder: "fa", order: "V" } }],
      ["pinned/pb", { data: { space: "B", url: "https://b.example/", title: "b", favicon: null, folder: "gone", order: "V" } }],
      ["essential/e1", { data: { url: "https://e.example/", title: "e", favicon: null, site: null, order: "V" } }],
    ]);
    const r = fromRecords(s, v);
    expect(r.spaces.map((x) => x.id)).toEqual(["B", "priv", "A"]);
    expect(r.spaces[2]!.folders).toEqual([{ id: "fa", name: "F2", collapsed: true }]);
    expect(r.spaces[2]!.pinned).toEqual([fav("pa", "https://a.example/", { title: "a", folder: "fa" })]);
    expect(r.spaces[0]!.pinned[0]!.folder).toBeUndefined();
    expect(r.essentials).toEqual([fav("e1", "https://e.example/", { title: "e", keepLoaded: false })]);
  });
  it("drops a pinned tab whose space record is a tombstone", () => {
    const v: Vault = new Map([
      ["space/A", { del: true }],
      ["pinned/pa", { data: { space: "A", url: "https://a.example/", title: "a", favicon: null, folder: null, order: "V" } }],
    ]);
    expect(fromRecords(st, v).spaces).toEqual([]);
  });
  it("round-trips toRecords", () => {
    const s = populated();
    const r = fromRecords(s, vaultOf(toRecords(s, new Map())));
    expect(r.spaces).toEqual(s.spaces);
    expect(r.essentials).toEqual(s.essentials);
  });
});

describe("untouched", () => {
  it("is true for a fresh install, false once an essential is added", () => {
    expect(untouched(initialState())).toBe(true);
    st = apply(st, { type: "openTab", windowId: st.windows[0]!.id, url: "https://a.example/" }, genId);
    expect(untouched(st)).toBe(true);
    st = apply(st, { type: "addEssential", id: Object.keys(st.tabs)[0]! }, genId);
    expect(untouched(st)).toBe(false);
  });
  it("is false with a renamed space or a second public space", () => {
    const s = structuredClone(st);
    s.spaces[0]!.name = "Autre";
    expect(untouched(s)).toBe(false);
    expect(untouched({ ...st, spaces: [...st.spaces, space("w", "W")] })).toBe(false);
  });
});

describe("mergeLocal", () => {
  const vault: Vault = new Map([
    ["space/V", { data: { name: "Perso", icon: "v", aura: "aube", profile: "default", order: "V" } }],
    ["folder/vf", { data: { space: "V", name: "Docs", order: "V" } }],
    ["pinned/vp", { data: { space: "V", url: "https://v.example/", title: "v", favicon: null, folder: null, order: "V" } }],
    ["essential/ve", { data: { url: "https://a.example/", title: "a", favicon: null, site: null, order: "V" } }],
  ]);
  it("keeps an essential with the same url once and remaps it", () => {
    const s = structuredClone(st);
    s.essentials = [fav("le", "https://a.example/"), fav("lb", "https://b.example/")];
    const r = mergeLocal(s, vault);
    expect(r.essentials.map((e) => e.id)).toEqual(["ve", "lb"]);
    // The untouched default space is dropped for the vault's: its chats and history go to the first one.
    expect(r.remap).toEqual({ le: "ve", [s.spaces[0]!.id]: "V" });
  });
  it("merges a space with the same name, its pinned tabs and folders", () => {
    const s = structuredClone(st);
    s.spaces = [space("L", " perso ", {
      folders: [{ id: "lf", name: "docs", collapsed: false }, { id: "lg", name: "Autre", collapsed: true }],
      pinned: [fav("lp", "https://v.example/"), fav("lq", "https://q.example/", { folder: "lf" }), fav("lr", "https://r.example/", { folder: "lg" })],
    })];
    const r = mergeLocal(s, vault);
    expect(r.spaces.map((x) => x.id)).toEqual(["V"]);
    expect(r.spaces[0]!.folders.map((f) => f.id)).toEqual(["vf", "lg"]);
    expect(r.spaces[0]!.pinned).toEqual([
      fav("vp", "https://v.example/", { title: "v" }),
      fav("lq", "https://q.example/", { folder: "vf" }),
      fav("lr", "https://r.example/", { folder: "lg" }),
    ]);
    expect(r.remap).toEqual({ L: "V", lf: "vf", lp: "vp" });
  });
  it("drops the untouched default, merges the default name, adds other spaces after the vault's", () => {
    expect(mergeLocal(st, vault).spaces.map((x) => x.id)).toEqual(["V"]);
    const other: Vault = new Map([["space/T", { data: { name: "Travail", icon: "t", aura: "aube", profile: "default", order: "V" } }]]);
    expect(mergeLocal(st, other).spaces.map((x) => x.id)).toEqual(["T"]);
    const s = structuredClone(st);
    s.spaces.push(space("W", "Travail", { pinned: [fav("wp", "https://w.example/")] }));
    s.spaces.push(space("P", "Secret", { private: true }));
    expect(mergeLocal(s, vault).spaces.map((x) => x.id)).toEqual(["V", "P", "W"]);
  });
  it("keeps the untouched default when the vault has no space", () => {
    expect(mergeLocal(st, new Map([["essential/ve", vault.get("essential/ve")!]])).spaces.map((x) => x.id)).toEqual(["g1"]);
  });
  it("never repeats an id the vault holds under another space", () => {
    const s = structuredClone(st);
    s.spaces.push(space("W", "Travail", { folders: [{ id: "vf", name: "Docs", collapsed: true }], pinned: [fav("vp", "https://v.example/"), fav("wp", "https://w.example/", { folder: "vf" })] }));
    const r = mergeLocal(s, vault);
    const ids = r.spaces.flatMap((x) => [x.id, ...x.folders.map((f) => f.id), ...x.pinned.map((p) => p.id)]);
    expect(ids.filter((id) => id === "vp" || id === "vf")).toEqual(["vf", "vp"]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(r.spaces.find((x) => x.id === "V")!.pinned.map((p) => p.id)).toEqual(["vp"]);
  });
  it("a merged pinned tab whose folder is gone gets no folder", () => {
    const s = structuredClone(st);
    s.spaces = [space("L", "Perso", { pinned: [fav("lq", "https://q.example/", { folder: "nowhere" })] })];
    expect(mergeLocal(s, vault).spaces[0]!.pinned[1]).toEqual(fav("lq", "https://q.example/"));
  });
});
