import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTabsSync } from "../../chrome/store/sync-tabs";
import { createSyncSettings } from "../../chrome/sync/settings.ts";
import { initialState } from "../../core/state/initial-state";
import type { BrowserState, Tab } from "../../shared/model";
import type { SyncRecord } from "../../shared/sync";

type Put = { kind: string; id: string; data: { tabs: { url: string; title: string; space: string }[] } };

// Linked to the vault the fake host answers with: nothing is published before.
const base = { ...initialState(() => "x"), syncLinked: "V" };
const PUBLIC = base.spaces[0]!.id;
const tab = (id: string, url: string, spaceId = PUBLIC) => ({ id, url, title: `T ${id}`, spaceId }) as Tab;
const withTabs = (...tabs: Tab[]): BrowserState => ({
  ...base,
  spaces: [...base.spaces, { ...base.spaces[0]!, id: "secret", name: "Secret", private: true }],
  tabs: Object.fromEntries(tabs.map((t) => [t.id, t])),
});

let state: BrowserState;
let puts: Put[];
let answer: "unready" | null | "on";
let self: string;
let failPut: boolean;
let sync: ReturnType<typeof createTabsSync>;

beforeEach(() => {
  vi.useFakeTimers();
  state = withTabs();
  puts = [];
  answer = "on";
  self = "me";
  failPut = false;
  const request = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === "sync.records") return answer === "on" ? { vaultId: "V", self, records: [] } : answer;
    if (method === "sync.put") {
      if (failPut) throw new Error("vault away");
      puts.push(...(params as { changes: Put[] }).changes);
      return null;
    }
    throw new Error(method);
  };
  sync = createTabsSync({ request, state: () => state, now: () => Date.now() });
});
afterEach(() => vi.useRealTimers());

const change = async (next: BrowserState) => {
  const previous = state;
  state = next;
  sync.changed(state, previous);
  await vi.advanceTimersByTimeAsync(0);
};

it("publishes only the web tabs of public spaces, under this device's id", async () => {
  await change(withTabs(tab("a", "https://exemple.fr/"), tab("b", "about:blank"), tab("c", "https://secret.fr/", "secret"), tab("d", "http://x.fr/")));
  expect(puts).toEqual([
    { kind: "tabs", id: "me", data: { tabs: [{ url: "https://exemple.fr/", title: "T a", space: "Perso" }, { url: "http://x.fr/", title: "T d", space: "Perso" }] } },
  ]);
});

it("nothing is published before the device is linked to this vault, nor while the merge or replace choice waits; at once after the link", async () => {
  const tabs = withTabs(tab("a", "https://a.fr/"));
  await change({ ...tabs, syncLinked: null, syncSpacesChoice: { spaces: 1, essentials: 0 } });
  await change({ ...tabs, syncLinked: "OTHER", syncSpacesChoice: null });
  sync.refresh();
  await vi.advanceTimersByTimeAsync(0);
  expect(puts).toEqual([]);
  // Only the link changes.
  await change(tabs);
  expect(puts.map((p) => p.data.tabs.map((t) => t.url))).toEqual([["https://a.fr/"]]);
});

it("the agent's tabs and site apps' tabs are not published, a tab the agent only visited is", async () => {
  await change(withTabs({ ...tab("a", "https://agent.fr/"), profile: "agent" }, { ...tab("s", "https://app.fr/"), profile: "site-app" }, { ...tab("v", "https://vu.fr/"), agentReached: true }));
  expect(puts[0]!.data.tabs.map((t) => t.url)).toEqual(["https://vu.fr/"]);
});

it("at most 200 tabs", async () => {
  await change(withTabs(...Array.from({ length: 250 }, (_, i) => tab(`t${i}`, `https://x.fr/${i}`))));
  expect(puts[0]!.data.tabs).toHaveLength(200);
});

it("two changes within 60 s write once, then the latest list at the end of the window", async () => {
  await change(withTabs(tab("a", "https://a.fr/")));
  await change(withTabs(tab("a", "https://a.fr/"), tab("b", "https://b.fr/")));
  expect(puts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(59_000);
  expect(puts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(puts.map((p) => p.data.tabs.map((t) => t.url))).toEqual([["https://a.fr/"], ["https://a.fr/", "https://b.fr/"]]);
});

it("an unchanged list writes nothing", async () => {
  await change(withTabs(tab("a", "https://a.fr/")));
  await vi.advanceTimersByTimeAsync(61_000);
  await change(withTabs(tab("a", "https://a.fr/"), tab("b", "about:blank")));
  await vi.advanceTimersByTimeAsync(61_000);
  expect(puts).toHaveLength(1);
});

it("a failed, unready or off put never throws and is retried at the next change", async () => {
  for (const [i, fail] of [() => (failPut = true), () => (answer = "unready"), () => (answer = null)].entries()) {
    fail();
    await change(withTabs(tab("a", `https://a.fr/${i}`)));
    expect(puts).toHaveLength(0);
    failPut = false;
    answer = "on";
    await vi.advanceTimersByTimeAsync(61_000);
    await change({ ...state, tabs: { ...state.tabs } });
    expect(puts).toHaveLength(1);
    puts = [];
    await vi.advanceTimersByTimeAsync(61_000);
  }
});

it("sync becoming readable publishes the current list once, with no tab change", async () => {
  state = withTabs(tab("a", "https://a.fr/"));
  answer = "unready";
  sync.refresh();
  await vi.advanceTimersByTimeAsync(0);
  answer = "on";
  sync.refresh();
  await vi.advanceTimersByTimeAsync(0);
  sync.refresh();
  await vi.advanceTimersByTimeAsync(61_000);
  expect(puts).toEqual([{ kind: "tabs", id: "me", data: { tabs: [{ url: "https://a.fr/", title: "T a", space: "Perso" }] } }]);
});

it("a new device id gets the unchanged list", async () => {
  await change(withTabs(tab("a", "https://a.fr/")));
  self = "me2";
  sync.refresh();
  await vi.advanceTimersByTimeAsync(61_000);
  expect(puts.map((p) => p.id)).toEqual(["me", "me2"]);
});

it("a failed put under a new device id is retried at the next change", async () => {
  await change(withTabs(tab("a", "https://a.fr/")));
  self = "me2";
  failPut = true;
  sync.refresh();
  await vi.advanceTimersByTimeAsync(61_000);
  failPut = false;
  // The failed put used the window: the change goes out at its end.
  await change({ ...state, tabs: { ...state.tabs } });
  await vi.advanceTimersByTimeAsync(61_000);
  expect(puts.map((p) => p.id)).toEqual(["me", "me2"]);
});

it("otherTabs: another device's list is capped: 200 tabs, long titles cut, too long addresses dropped", async () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ url: `https://x.fr/${i}`, title: "t".repeat(400), space: "Perso" }));
  const records: SyncRecord[] = [{ kind: "tabs", id: "mac", v: { c: 1, d: "x" }, data: { tabs: [{ url: `https://x.fr/${"a".repeat(2100)}`, title: "long", space: "Perso" }, ...many] } }];
  const request = async (method: string) => (method === "sync.records" ? { vaultId: "V", self: "me", records } : [{ id: "mac", name: "Mac", self: false }]);
  const s = createSyncSettings({ request, reauth: async () => true, dispatch: () => {}, resend: () => {}, chooseSpaces: async () => {}, pick: async () => null, suggestions: async () => [], primaryPassword: () => false });
  const out = await s.otherTabs();
  expect(out).toHaveLength(199);
  expect(out[0]).toEqual({ device: "Mac", url: "https://x.fr/0", title: "t".repeat(300), space: "Perso" });
});

it("otherTabs: the tabs records of the other current members, named by their device", async () => {
  const v = { c: 1, d: "x" };
  const records: SyncRecord[] = [
    { kind: "tabs", id: "me", v, data: { tabs: [{ url: "https://moi.fr/", title: "Moi", space: "Perso" }] } },
    { kind: "tabs", id: "mac", v, data: { tabs: [{ url: "https://exemple.fr/", title: "Exemple", space: "Travail" }, { url: "javascript:alert(1)", title: "x", space: "y" }, null] } },
    { kind: "tabs", id: "gone", v, data: { tabs: [{ url: "https://parti.fr/", title: "Parti", space: "Perso" }] } },
  ];
  let on: unknown = { vaultId: "V", self: "me", records };
  const request = async (method: string) => {
    if (method === "sync.records") return on;
    if (method === "sync.devices") return [{ id: "me", name: "Moi", self: true }, { id: "mac", name: "Mac", self: false }, { id: "pc", name: "PC", self: false }];
    throw new Error(method);
  };
  const s = createSyncSettings({ request, reauth: async () => true, dispatch: () => {}, resend: () => {}, chooseSpaces: async () => {}, pick: async () => null, suggestions: async () => [], primaryPassword: () => false });
  expect(await s.otherTabs()).toEqual([{ device: "Mac", url: "https://exemple.fr/", title: "Exemple", space: "Travail" }]);
  on = "unready";
  expect(await s.otherTabs()).toEqual([]);
  on = null;
  expect(await s.otherTabs()).toEqual([]);
});
