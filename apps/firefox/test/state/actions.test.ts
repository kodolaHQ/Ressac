import { MachineIdleSchema, validAgentDomain } from "../../shared/settings";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { apply, memorySession, withEssentials } from "../../core/state/actions";
import { keepsLoaded, keptLoaded } from "../../shared/model";
import { initialState } from "../../core/state/initial-state";
import { SchemaAction, type Action } from "../../shared/api";
import { AGENT_PROFILE, FAVICON_MAX, permissionProfiles, siteProfile, sitePlacement, spaceKey, historyContext, privateTab, profilesInUse, tabProfile, URL_ACTIONS, URL_APPLICATIONS, URL_SETTINGS, urlAction, urlWorkflow, urlRecap, recapOfUrl, type BrowserState, type Tab } from "../../shared/model";

let n = 0;
const genId = () => `g${++n}`;
let e: BrowserState;
let F: string; // window
let P: string; // space « Perso »
const ag = (a: Action) => (e = apply(e, a, genId));
const fen = () => e.windows.find((f) => f.id === F)!;
const order = (space = P) => fen().order[space] ?? [];
const active = (space = P) => fen().active[space] ?? null;
const open = (url: string, extra: Partial<Extract<Action, { type: "openTab" }>> = {}) => {
  ag({ type: "openTab", windowId: F, url, ...extra });
  return Object.keys(e.tabs).at(-1)!;
};

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object") {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

beforeEach(() => {
  n = 0;
  e = initialState(genId);
  F = e.windows[0]!.id;
  P = e.spaces[0]!.id;
});

test("initial state: one Perso space, one window, no tab, Google", () => {
  expect(e.version).toBe(3);
  expect(e.spaces).toEqual([{ id: P, name: "Perso", icon: "🏠", pinned: [], folders: [], private: false, profile: "default", aura: "aube" }]);
  expect(e.profiles).toEqual([{ id: "default" }]);
  expect(e.windows).toHaveLength(1);
  expect(e.tabs).toEqual({});
  expect(e.settings.engine).toBe("google");
  expect(fen()).toMatchObject({ activeSpace: P, compact: false, agentPanelOpen: false, recentlyClosed: [] });
});

test("open three tabs then close the active middle one → the next becomes active", () => {
  const a = open("https://a.test/");
  const b = open("https://b.test/");
  const c = open("https://c.test/", { activate: false });
  expect(order()).toEqual([a, b, c]);
  expect(active()).toBe(b);
  ag({ type: "closeTab", id: b });
  expect(order()).toEqual([a, c]);
  expect(active()).toBe(c);
  expect(e.tabs[b]).toBeUndefined();
});

test("closing the active tab at the end of the list → the previous becomes active", () => {
  const a = open("https://a.test/");
  const b = open("https://b.test/");
  ag({ type: "closeTab", id: b });
  expect(active()).toBe(a);
});

test("closing the last tab of the space → active null", () => {
  const a = open("https://a.test/");
  ag({ type: "closeTab", id: a });
  expect(active()).toBeNull();
  expect(order()).toEqual([]);
});

test("closing an inactive tab does not change the active one", () => {
  const a = open("https://a.test/");
  const b = open("https://b.test/");
  ag({ type: "closeTab", id: a });
  expect(active()).toBe(b);
});

test("openTab with apres inserts right after; a new tab has default values", () => {
  const a = open("https://a.test/");
  const b = open("https://b.test/");
  const c = open("https://c.test/", { after: a });
  expect(order()).toEqual([a, c, b]);
  expect(e.tabs[c]).toEqual({
    id: c, windowId: F, spaceId: P, url: "https://c.test/", title: "https://c.test/", favicon: null, link: null,
    openedByAgent: false, agentReached: true, everAgent: true, loading: false, canGoBack: false, canGoForward: false, zoom: 1, crashed: false, error: null,
  });
});

test("link opened from a tab of a background space: it stays in that space; from a displayed essential, in the displayed space", () => {
  const a = open("https://a.test/");
  const g = open("https://mail.google.com/");
  ag({ type: "addEssential", id: g });
  ag({ type: "createSpace", name: "Privé", icon: "🔒", private: true, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  const c = open("https://c.test/", { after: a });
  expect(e.tabs[c]!.spaceId).toBe(P);
  expect(order(P)).toEqual([a, c]);
  expect(order(B)).toEqual([]);
  expect(fen().activeSpace).toBe(B);
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const D = e.spaces[2]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  const m = open("https://m.test/", { after: g });
  expect(e.tabs[m]!.spaceId).toBe(D);
});

test("tab opened by the agent: openedByAgent true", () => {
  const a = open("http://localhost:5280/", { openedByAgent: true });
  expect(e.tabs[a]!.openedByAgent).toBe(true);
});

test("a tab the agent opens for a discussion keeps that discussion", () => {
  const a = open("https://a.test/", { openedByAgent: true, chat: "c1" });
  const b = open("https://b.test/", { openedByAgent: true });
  expect([e.tabs[a]!.chat, e.tabs[b]!.chat]).toEqual(["c1", undefined]);
});

test("a search tab reused by another discussion moves to it", () => {
  const a = open("https://a.test/", { openedByAgent: true, chat: "c1" });
  ag(SchemaAction.parse({ type: "updateTab", id: a, fields: { chat: "c2" } }));
  expect(e.tabs[a]!.chat).toBe("c2");
});

test("showChat: the window's panel shows the discussion; `open` opens the panel too", () => {
  ag({ type: "showChat", windowId: F, chatId: "c1" });
  expect(fen()).toMatchObject({ agentChat: "c1", agentPanelOpen: false });
  const before = e;
  ag({ type: "showChat", windowId: F, chatId: "c1" });
  expect(e).toBe(before);
  ag({ type: "showChat", windowId: F, chatId: "c2", open: true });
  expect(fen()).toMatchObject({ agentChat: "c2", agentPanelOpen: true });
});

describe("agentReached (masking sources, spec § 5.3)", () => {
  // Read after `open` has replaced the state.
  const reached = (id: string) => e.tabs[id]!.agentReached;
  test("openTab from the agent, or without saying who: reached by the agent (fail closed); the UI's says false", () => {
    expect(reached(open("https://a.test/", { openedByAgent: true }))).toBe(true);
    expect(reached(open("https://b.test/"))).toBe(true);
    expect(reached(open("https://c.test/", { agentReached: false }))).toBe(false);
  });

  test("agentNavigated takes a user tab over, for good in its back/forward history", () => {
    const a = open("https://a.test/", { agentReached: false });
    expect(e.tabs[a]).toMatchObject({ agentReached: false, everAgent: false });
    ag({ type: "agentNavigated", id: a });
    expect(e.tabs[a]).toMatchObject({ agentReached: true, everAgent: true });
    const before = e;
    expect(apply(e, { type: "agentNavigated", id: a }, genId)).toBe(before);
    expect(apply(e, { type: "agentNavigated", id: "nope" }, genId)).toBe(before);
  });

  const commit = (id: string, url: string, o: { history?: boolean; sameDocument?: boolean } = {}) =>
    ag({ type: "locationCommitted", id, url, history: o.history ?? false, sameDocument: o.sameDocument ?? false });

  test("the user's own load gives an agent tab back only when it commits, by its original address", () => {
    const a = open("https://agent.test/", { openedByAgent: true });
    ag({ type: "userNavigating", id: a, url: "https://bank.test/" });
    // Not before the commit: the agent's page is still shown, its notes stay the agent's.
    expect(e.tabs[a]).toMatchObject({ agentReached: true, userLoad: "https://bank.test/" });
    expect(historyContext(e, a)!.byAgent).toBe(true);
    commit(a, "https://agent.test/#x", { sameDocument: true });
    expect(e.tabs[a]).toMatchObject({ agentReached: true, userLoad: "https://bank.test/" });
    // A redirect keeps the load's original address.
    commit(a, "https://bank.test/");
    expect(e.tabs[a]!.agentReached).toBe(false);
    expect(e.tabs[a]!.userLoad).toBeUndefined();
  });

  test("a user load that never commits (204, download, « Rester ») or another page's commit leaves the tab the agent's", () => {
    const a = open("https://agent.test/", { openedByAgent: true });
    ag({ type: "userNavigating", id: a, url: "https://bank.test/" });
    ag({ type: "loadStopped", id: a });
    expect(e.tabs[a]!.userLoad).toBeUndefined();
    commit(a, "https://bank.test/");
    expect(e.tabs[a]!.agentReached).toBe(true);
    ag({ type: "userNavigating", id: a, url: "https://bank.test/" });
    commit(a, "https://elsewhere.test/");
    expect(e.tabs[a]).toMatchObject({ agentReached: true });
    expect(e.tabs[a]!.userLoad).toBeUndefined();
    // The agent navigating meanwhile cancels the user's load.
    ag({ type: "userNavigating", id: a, url: "https://bank.test/" });
    ag({ type: "agentNavigated", id: a });
    expect(e.tabs[a]!.userLoad).toBeUndefined();
  });

  test("a reload or the agent tab's own address entered again keeps it the agent's; a user tab needs no marker", () => {
    const a = open("https://agent.test/page", { openedByAgent: true });
    const before = e;
    expect(apply(e, { type: "userNavigating", id: a, url: "https://agent.test/page" }, genId)).toBe(before);
    const u = open("https://u.test/", { agentReached: false });
    const mid = e;
    expect(apply(e, { type: "userNavigating", id: u, url: "https://other.test/" }, genId)).toBe(mid);
  });

  test("a back/forward load in a tab the agent ever reached is the agent's; in one it never reached, nothing changes", () => {
    const a = open("https://u.test/", { agentReached: false });
    ag({ type: "agentNavigated", id: a });
    ag({ type: "userNavigating", id: a, url: "https://mine.test/" });
    commit(a, "https://mine.test/");
    expect(e.tabs[a]).toMatchObject({ agentReached: false, everAgent: true });
    commit(a, "https://agent.test/", { history: true });
    expect(e.tabs[a]!.agentReached).toBe(true);
    // A same-document back (pushState entries) too.
    ag({ type: "userNavigating", id: a, url: "https://mine.test/" });
    commit(a, "https://mine.test/");
    commit(a, "", { history: true, sameDocument: true });
    expect(e.tabs[a]!.agentReached).toBe(true);
    const u = open("https://u2.test/", { agentReached: false });
    const before = e;
    expect(apply(e, { type: "locationCommitted", id: u, url: "https://u2.test/0", history: true, sameDocument: false }, genId)).toBe(before);
  });

  test("an essential's tweak with script makes the tab the agent's while applied; a style-only one keeps it the user's", () => {
    const a = open("https://web.whatsapp.com/", { agentReached: false });
    const before = e;
    expect(apply(e, { type: "tweakScript", id: a, script: false, main: true }, genId)).toBe(before);
    ag({ type: "tweakScript", id: a, script: true, main: false });
    expect(historyContext(e, a)!.byAgent).toBe(true);
    // A subframe without script does not clear it; the next page's main frame without script does.
    ag({ type: "tweakScript", id: a, script: false, main: false });
    expect(e.tabs[a]!.tweakScript).toBe(true);
    ag({ type: "tweakScript", id: a, script: false, main: true });
    expect(e.tabs[a]!.tweakScript).toBeUndefined();
    expect(e.tabs[a]!.agentReached).toBe(false);
  });

  test("keepTab hands the tab to the user's list but leaves it reached by the agent", () => {
    const a = open("https://a.test/", { openedByAgent: true });
    ag({ type: "keepTab", id: a });
    expect(e.tabs[a]).toMatchObject({ openedByAgent: false, agentReached: true, everAgent: true });
  });

  test("a tab opened by a page inherits its opener's flag; an unknown opener counts as the agent's", () => {
    const user = open("https://u.test/", { agentReached: false });
    const agent = open("https://g.test/", { openedByAgent: true });
    expect(reached(open("https://u.test/2", { opener: user, after: user }))).toBe(false);
    expect(reached(open("https://g.test/2", { opener: agent, after: agent }))).toBe(true);
    // The opener wins over what the opening says: a page cannot launder its tab.
    expect(reached(open("https://g.test/3", { opener: agent, agentReached: false }))).toBe(true);
    expect(reached(open("https://x.test/", { opener: "gone" }))).toBe(true);
  });

  test("a favorite and a reopened tab are the user's own", () => {
    const a = open("https://a.test/", { openedByAgent: true });
    ag({ type: "pinTab", id: a });
    ag({ type: "closeTab", id: a });
    ag({ type: "openFavorite", windowId: F, kind: "pinned", id: e.spaces[0]!.pinned[0]!.id });
    expect(Object.values(e.tabs).at(-1)!.agentReached).toBe(false);
    const b = open("https://b.test/", { openedByAgent: true });
    ag({ type: "closeTab", id: b });
    ag({ type: "reopenClosedTab", windowId: F });
    expect(Object.values(e.tabs).at(-1)).toMatchObject({ url: "https://b.test/", agentReached: false });
  });

  test("historyContext carries byAgent: the tab's agentReached", () => {
    const a = open("https://a.test/", { agentReached: false });
    expect(historyContext(e, a)).toEqual({ spaceId: P, private: false, byAgent: false });
    ag({ type: "agentNavigated", id: a });
    expect(historyContext(e, a)).toEqual({ spaceId: P, private: false, byAgent: true });
  });
});

test("moveTab reorders (clamped index)", () => {
  const a = open("https://a.test/");
  const b = open("https://b.test/");
  const c = open("https://c.test/");
  ag({ type: "moveTab", id: c, index: 0 });
  expect(order()).toEqual([c, a, b]);
  ag({ type: "moveTab", id: c, index: 99 });
  expect(order()).toEqual([a, b, c]);
});

test("reopenClosedTab reopens the most recent one and removes it from the stack; stack limited to 20", () => {
  for (let i = 0; i < 25; i++) ag({ type: "closeTab", id: open(`https://${i}.test/`) });
  expect(fen().recentlyClosed).toHaveLength(20);
  expect(fen().recentlyClosed[0]).toEqual({ url: "https://24.test/", spaceId: P });
  ag({ type: "reopenClosedTab", windowId: F });
  expect(e.tabs[active()!]!.url).toBe("https://24.test/");
  expect(fen().recentlyClosed[0]!.url).toBe("https://23.test/");
});

test("clearRecentlyClosed empties every window's closed tabs", () => {
  ag({ type: "closeTab", id: open("https://a.test/") });
  ag({ type: "clearRecentlyClosed" });
  expect(fen().recentlyClosed).toEqual([]);
  const before = e;
  ag({ type: "clearRecentlyClosed" });
  expect(e).toBe(before);
});

test("reopenClosedTab with an empty stack changes nothing", () => {
  const before = e;
  ag({ type: "reopenClosedTab", windowId: F });
  expect(e).toBe(before);
});

test("pinning a tab creates a favorite in the space and the tab leaves ordre", () => {
  const a = open("https://a.test/");
  ag({ type: "updateTab", id: a, fields: { title: "A", favicon: "https://a.test/f.ico" } });
  ag({ type: "pinTab", id: a });
  const [fav] = e.spaces[0]!.pinned;
  expect(fav).toMatchObject({ url: "https://a.test/", title: "A", favicon: "https://a.test/f.ico" });
  expect(e.tabs[a]!.link).toEqual({ type: "pinned", id: fav!.id });
  expect(order()).toEqual([]);
  expect(active()).toBe(a);
});

test("closing a pinned tab: the favorite stays, nothing enters recentlyClosed", () => {
  const a = open("https://a.test/");
  ag({ type: "pinTab", id: a });
  ag({ type: "closeTab", id: a });
  expect(e.spaces[0]!.pinned).toHaveLength(1);
  expect(fen().recentlyClosed).toEqual([]);
  expect(active()).toBeNull();
});

test("openFavorite creates the linked tab then reuses it", () => {
  const a = open("https://a.test/");
  ag({ type: "pinTab", id: a });
  const favId = e.spaces[0]!.pinned[0]!.id;
  ag({ type: "closeTab", id: a });
  ag({ type: "openFavorite", windowId: F, kind: "pinned", id: favId });
  const fresh = active()!;
  expect(e.tabs[fresh]).toMatchObject({ url: "https://a.test/", link: { type: "pinned", id: favId } });
  open("https://b.test/");
  ag({ type: "openFavorite", windowId: F, kind: "pinned", id: favId });
  expect(active()).toBe(fresh);
  expect(Object.keys(e.tabs)).toHaveLength(2);
});

test("unpinning: the favorite disappears, the linked tab becomes normal again", () => {
  const a = open("https://a.test/");
  ag({ type: "pinTab", id: a });
  ag({ type: "unpin", spaceId: P, favoriteId: e.spaces[0]!.pinned[0]!.id });
  expect(e.spaces[0]!.pinned).toEqual([]);
  expect(e.tabs[a]!.link).toBeNull();
  expect(order()).toEqual([a]);
});

test("moveEssential puts an essential at the given place; unknown id or same place changes nothing", () => {
  for (const url of ["https://a.example/", "https://b.example/", "https://c.example/"]) ag({ type: "addEssential", id: open(url) });
  const [a, b, c] = e.essentials.map((x) => x.id) as [string, string, string];
  ag({ type: "moveEssential", favoriteId: c, index: 0 });
  expect(e.essentials.map((x) => x.id)).toEqual([c, a, b]);
  ag({ type: "moveEssential", favoriteId: c, index: 99 });
  expect(e.essentials.map((x) => x.id)).toEqual([a, b, c]);
  ag({ type: "moveEssential", favoriteId: "unknown", index: 0 });
  ag({ type: "moveEssential", favoriteId: a, index: 0 });
  expect(e.essentials.map((x) => x.id)).toEqual([a, b, c]);
});

test("moveSpace puts a space at the given place; unknown id or same place changes nothing", () => {
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  ag({ type: "createSpace", name: "Perso", icon: "🏠", private: false, profile: "default", windowId: F });
  const [a, b, c] = e.spaces.map((x) => x.id) as [string, string, string];
  ag({ type: "moveSpace", id: c, index: 0 });
  expect(e.spaces.map((x) => x.id)).toEqual([c, a, b]);
  ag({ type: "moveSpace", id: c, index: 99 });
  expect(e.spaces.map((x) => x.id)).toEqual([a, b, c]);
  ag({ type: "moveSpace", id: "unknown", index: 0 });
  ag({ type: "moveSpace", id: a, index: 0 });
  expect(e.spaces.map((x) => x.id)).toEqual([a, b, c]);
});

test("essentials shared by all spaces; removing an essential", () => {
  const a = open("https://mail.google.com/");
  ag({ type: "addEssential", id: a });
  expect(e.essentials).toHaveLength(1);
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  expect(fen().activeSpace).toBe(B);
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  // One tab per window for an essential: the same Gmail, without reloading, in every space.
  expect(active(B)).toBe(a);
  expect(Object.keys(e.tabs)).toEqual([a]);
  ag({ type: "removeEssential", favoriteId: e.essentials[0]!.id });
  expect(e.essentials).toEqual([]);
  // Back to a normal tab of « Perso », it is no longer displayed in « Boulot ».
  expect(order(P)).toEqual([a]);
  expect(active(B)).toBeNull();
});

test("closing an essential displayed in two spaces: no space keeps a vanished active tab", () => {
  const a = open("https://mail.google.com/");
  ag({ type: "addEssential", id: a });
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  ag({ type: "closeTab", id: a });
  expect(active(P)).toBeNull();
  expect(active(B)).toBeNull();
});

test("deleting the origin space of an essential open elsewhere: the other space no longer points to it", () => {
  const a = open("https://mail.google.com/");
  ag({ type: "addEssential", id: a });
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  ag({ type: "deleteSpace", id: P });
  const remaining = active(B);
  expect(remaining === null || !!e.tabs[remaining]).toBe(true);
});

test("activateSpace keeps each space's own active tab", () => {
  const a = open("https://a.test/");
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default" });
  const B = e.spaces[1]!.id;
  expect(fen().activeSpace).toBe(P);
  ag({ type: "activateSpace", windowId: F, id: B });
  const b = open("https://b.test/");
  expect(e.tabs[b]!.spaceId).toBe(B);
  ag({ type: "activateSpace", windowId: F, id: P });
  expect(active()).toBe(a);
  expect(active(B)).toBe(b);
});

test("activateTab of another space switches the active space", () => {
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  const b = open("https://b.test/");
  ag({ type: "activateSpace", windowId: F, id: P });
  ag({ type: "activateTab", id: b });
  expect(fen().activeSpace).toBe(B);
});

test("activateTab keepSpace: the tab becomes its space's, the window stays on its own", () => {
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  const b1 = open("https://b1.test/");
  open("https://b2.test/");
  ag({ type: "activateSpace", windowId: F, id: P });
  ag({ type: "activateTab", id: b1, keepSpace: true });
  expect(fen().activeSpace).toBe(P);
  expect(active(B)).toBe(b1);
});

test("updateSpace changes the name and the icon", () => {
  ag({ type: "updateSpace", id: P, name: "Maison", icon: "🏡", private: false, profile: "default" });
  expect(e.spaces[0]).toMatchObject({ name: "Maison", icon: "🏡", private: false, profile: "default" });
});

test("updateSpace with no change leaves the state unchanged", () => {
  const before = e;
  ag({ type: "updateSpace", id: P, name: "Perso", icon: "🏠", private: false, profile: "default" });
  expect(e).toBe(before);
});

test("createSpace with a new sign-in profile: a fresh profile; with an existing profile: it is reused", () => {
  ag({ type: "createSpace", name: "Banque", icon: "🏦", private: true, profile: "new" });
  const bank = e.spaces[1]!;
  expect(bank).toMatchObject({ name: "Banque", private: true });
  expect(bank.profile).not.toBe("default");
  expect(bank.profile).not.toBe("new");
  expect(e.profiles).toEqual([{ id: "default" }, { id: bank.profile }]);
  ag({ type: "createSpace", name: "Comptes", icon: "📒", private: false, profile: bank.profile });
  expect(e.spaces[2]!.profile).toBe(bank.profile);
  expect(e.profiles).toHaveLength(2);
});

test("createSpace on an unknown sign-in profile is refused", () => {
  const before = e;
  ag({ type: "createSpace", name: "X", icon: "❓", private: false, profile: "inconnu" });
  expect(e).toBe(before);
});

test("updateSpace that leaves a sign-in profile unused removes it, including the default profile", () => {
  ag({ type: "createSpace", name: "Banque", icon: "🏦", private: false, profile: "new" });
  const bank = e.spaces[1]!;
  ag({ type: "updateSpace", id: bank.id, name: "Banque", icon: "🏦", private: false, profile: "default" });
  expect(e.profiles).toEqual([{ id: "default" }]);
  ag({ type: "updateSpace", id: bank.id, name: "Banque", icon: "🏦", private: false, profile: "new" });
  const fresh = e.spaces[1]!.profile;
  ag({ type: "updateSpace", id: P, name: "Perso", icon: "🏠", private: false, profile: fresh });
  expect(e.profiles).toEqual([{ id: fresh }]);
  expect(e.spaces.every((x) => x.profile === fresh)).toBe(true);
});

test("deleteSpace removes the sign-in profile it was the only one using", () => {
  ag({ type: "createSpace", name: "Banque", icon: "🏦", private: false, profile: "new" });
  const bank = e.spaces[1]!;
  ag({ type: "deleteSpace", id: bank.id });
  expect(e.profiles).toEqual([{ id: "default" }]);
});

test("essential opened in a space with another key (private or other profile): a second tab, never the same", () => {
  const a = open("https://mail.google.com/");
  ag({ type: "addEssential", id: a });
  const essential = e.essentials[0]!.id;
  ag({ type: "createSpace", name: "Privé", icon: "🔒", private: true, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: essential });
  const b = active(B)!;
  expect(b).not.toBe(a);
  expect(e.tabs[b]).toMatchObject({ spaceId: B, link: { type: "essential", id: essential } });
  expect(active(P)).toBe(a);
  // Same key (not private, default profile): Perso's tab is reused.
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const C = e.spaces[2]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: essential });
  expect(active(C)).toBe(a);
  // Same key as the private space: its tab is reused.
  ag({ type: "createSpace", name: "Privé 2", icon: "🔐", private: true, profile: "default", windowId: F });
  const D = e.spaces[3]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: essential });
  expect(active(D)).toBe(b);
  expect(Object.keys(e.tabs)).toHaveLength(2);
});

test("updateSpace that changes a space's key: the tab that a space of the old key displays comes back to it", () => {
  const a = open("https://mail.google.com/");
  ag({ type: "addEssential", id: a });
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  expect(active(B)).toBe(a);
  ag({ type: "updateSpace", id: P, name: "Perso", icon: "🏠", private: true, profile: "default" });
  expect(e.tabs[a]!.spaceId).toBe(B);
  expect(active(B)).toBe(a);
  expect(active(P)).toBeNull();
});

test("updateSpace that changes a space's key: a tab that no other space displays stays with it, the others let go of it", () => {
  const a = open("https://mail.google.com/");
  ag({ type: "addEssential", id: a });
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  ag({ type: "createSpace", name: "Coffre", icon: "🔒", private: true, profile: "default", windowId: F });
  const C = e.spaces[2]!.id;
  // C (other key) cannot display it; B, with the same key as P, does not display it.
  ag({ type: "updateSpace", id: P, name: "Perso", icon: "🏠", private: true, profile: "default" });
  expect(e.tabs[a]!.spaceId).toBe(P);
  expect(active(P)).toBe(a);
  expect(active(B)).toBeNull();
  expect(active(C)).toBeNull();
});

test("updateSpace: pointers of other spaces that stayed compatible are kept", () => {
  const a = open("https://mail.google.com/");
  ag({ type: "addEssential", id: a });
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  ag({ type: "updateSpace", id: P, name: "Maison", icon: "🏡", private: false, profile: "default" });
  expect(active(B)).toBe(a);
});

test("updateSpace: an essential shared by two private spaces stays private when its owner no longer is", () => {
  // « Banque » and « Banque pro », private on the same profile; the Gmail tab belongs to Banque, also displayed in Banque pro.
  ag({ type: "createSpace", name: "Banque", icon: "🏦", private: true, profile: "new", windowId: F });
  const bank = e.spaces[1]!;
  const g = open("https://mail.google.com/");
  ag({ type: "addEssential", id: g });
  ag({ type: "createSpace", name: "Banque pro", icon: "💳", private: true, profile: bank.profile, windowId: F });
  const pro = e.spaces[2]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  expect(active(pro)).toBe(g);
  expect(e.tabs[g]!.spaceId).toBe(bank.id);
  ag({ type: "updateSpace", id: bank.id, name: "Banque", icon: "🏦", private: false, profile: bank.profile });
  // The tab goes to Banque pro (still private); Banque, now non-private, lets go of it.
  expect(e.tabs[g]!.spaceId).toBe(pro);
  expect(active(pro)).toBe(g);
  expect(active(bank.id)).toBeNull();
  expect(privateTab(e, e.tabs[g]!)).toBe(true);
  // No tab is displayed under a key different from its owner's.
  for (const [space, id] of Object.entries(fen().active))
    if (id) expect(spaceKey(e, space)).toBe(spaceKey(e, e.tabs[id]!.spaceId));
});

test("updateSpace: several spaces display the tab under the old key, the first in space order takes it back", () => {
  ag({ type: "createSpace", name: "Banque", icon: "🏦", private: true, profile: "new", windowId: F });
  const bank = e.spaces[1]!;
  const g = open("https://mail.google.com/");
  ag({ type: "addEssential", id: g });
  const essential = e.essentials[0]!.id;
  ag({ type: "createSpace", name: "Banque pro", icon: "💳", private: true, profile: bank.profile, windowId: F });
  const pro = e.spaces[2]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: essential });
  ag({ type: "createSpace", name: "Impôts", icon: "🧾", private: true, profile: bank.profile, windowId: F });
  const taxes = e.spaces[3]!.id;
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: essential });
  ag({ type: "updateSpace", id: bank.id, name: "Banque", icon: "🏦", private: false, profile: bank.profile });
  expect(e.tabs[g]!.spaceId).toBe(pro);
  expect(active(pro)).toBe(g);
  expect(active(taxes)).toBe(g);
  expect(active(bank.id)).toBeNull();
});

test("historyContext: a shared essential counts in the space that displays it, otherwise in its own; unknown: private", () => {
  const g = open("https://mail.google.com/");
  ag({ type: "addEssential", id: g });
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  expect(historyContext(e, g)).toEqual({ spaceId: P, private: false, byAgent: true });
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  expect(e.tabs[g]!.spaceId).toBe(P);
  expect(historyContext(e, g)).toEqual({ spaceId: B, private: false, byAgent: true });
  // Back in Perso, which also displays it: the visit returns there.
  ag({ type: "activateSpace", windowId: F, id: P });
  expect(historyContext(e, g)).toEqual({ spaceId: P, private: false, byAgent: true });
  // Displayed in an unknown space: private, to be safe.
  const bizarre = structuredClone(e);
  const f = bizarre.windows[0]!;
  f.activeSpace = "disparu";
  f.active["disparu"] = g;
  expect(historyContext(bizarre, g)).toEqual({ spaceId: "disparu", private: true, byAgent: true });
  expect(historyContext(e, "inexistant")).toBeNull();
});

test("historyContext: a tab in its own login profile (the agent's) records nothing", () => {
  const t = open("https://moteur.test/?q=x", { profile: AGENT_PROFILE });
  expect(historyContext(e, t)).toBeNull();
});

test("spaceKey, privateTab, tabProfile", () => {
  ag({ type: "createSpace", name: "Banque", icon: "🏦", private: true, profile: "new" });
  const bank = e.spaces[1]!;
  expect(spaceKey(e, P)).toBe("default|false");
  expect(spaceKey(e, bank.id)).toBe(`${bank.profile}|true`);
  expect(spaceKey(e, "inconnu")).not.toBe(spaceKey(e, P));
  ag({ type: "activateSpace", windowId: F, id: bank.id });
  const idO = open("https://banque.test/");
  const o = e.tabs[idO]!;
  expect(privateTab(e, o)).toBe(true);
  expect(tabProfile(e, o)).toBe(bank.profile);
  ag({ type: "activateSpace", windowId: F, id: P });
  const idP = open("https://a.test/");
  const p = e.tabs[idP]!;
  expect(privateTab(e, p)).toBe(false);
  expect(tabProfile(e, p)).toBe("default");
  const orphan: Tab = { ...p, spaceId: "disparu" };
  expect(privateTab(e, orphan)).toBe(true);
});

test("deleteSpace closes its tabs and switches the windows", () => {
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const B = e.spaces[1]!.id;
  const b = open("https://b.test/");
  ag({ type: "deleteSpace", id: B });
  expect(e.spaces.map((x) => x.id)).toEqual([P]);
  expect(e.tabs[b]).toBeUndefined();
  expect(fen().activeSpace).toBe(P);
  expect(fen().order[B]).toBeUndefined();
});

test("deleting the last space is refused", () => {
  const before = e;
  ag({ type: "deleteSpace", id: P });
  expect(e).toBe(before);
});

test("openWindow on a given space; closeWindow moves its tabs to the remaining window", () => {
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default" });
  const B = e.spaces[1]!.id;
  ag({ type: "openWindow", id: "f2", spaceId: B });
  const f2 = e.windows.find((f) => f.id === "f2")!;
  expect(f2).toMatchObject({ activeSpace: B, order: { [P]: [], [B]: [] }, active: { [P]: null, [B]: null } });
  ag({ type: "openTab", windowId: "f2", url: "https://x.test/" });
  const x = Object.keys(e.tabs).at(-1)!;
  ag({ type: "closeWindow", id: "f2" });
  expect(e.windows).toHaveLength(1);
  expect(e.tabs[x]).toMatchObject({ windowId: F, spaceId: B });
  expect(e.windows[0]!.order[B]).toEqual([x]);
});

test("closing the last window does not change the state", () => {
  const before = e;
  ag({ type: "closeWindow", id: F });
  expect(e).toBe(before);
});

test("toggleCompact, toggleAgentPanel, chooseEngine", () => {
  ag({ type: "toggleCompact", windowId: F });
  ag({ type: "toggleAgentPanel", windowId: F });
  ag({ type: "chooseEngine", engine: "qwant" });
  expect(fen()).toMatchObject({ compact: true, agentPanelOpen: true });
  expect(e.settings.engine).toBe("qwant");
});

test("chooseLanguage and setLocale; an unknown language is refused", () => {
  expect(e.settings.language).toBe("system");
  ag({ type: "chooseLanguage", language: "en" });
  expect(e.settings.language).toBe("en");
  ag({ type: "setLocale", locale: "fr" });
  expect(e.locale).toBe("fr");
  expect(SchemaAction.safeParse({ type: "chooseLanguage", language: "<script>" }).success).toBe(false);
  expect(SchemaAction.safeParse({ type: "chooseLanguage", language: "system" }).success).toBe(true);
});

test("chooseAppearance: like the Mac by default; an unknown look is refused", () => {
  expect(e.settings.appearance).toBe("system");
  ag({ type: "chooseAppearance", appearance: "dark" });
  expect(e.settings.appearance).toBe("dark");
  expect(SchemaAction.safeParse({ type: "chooseAppearance", appearance: "sepia" }).success).toBe(false);
});

test("chooseEngine custom: the address is kept when another engine is chosen; an invalid one is refused", () => {
  ag({ type: "chooseEngine", engine: "custom", custom: "https://kagi.com/search?q=%s" });
  expect(e.settings).toMatchObject({ engine: "custom", customEngine: "https://kagi.com/search?q=%s" });
  ag({ type: "chooseEngine", engine: "brave" });
  expect(e.settings).toMatchObject({ engine: "brave", customEngine: "https://kagi.com/search?q=%s" });
  expect(SchemaAction.safeParse({ type: "chooseEngine", engine: "custom", custom: "http://x.com/?q=%s" }).success).toBe(false);
  expect(SchemaAction.safeParse({ type: "chooseEngine", engine: "custom", custom: "https://x.com/" }).success).toBe(false);
  // Unparsed, as the chrome dispatches it: the reducer refuses it too.
  ag({ type: "chooseEngine", engine: "custom", custom: "javascript:alert(1)//%s" });
  expect(e.settings.customEngine).toBe("https://kagi.com/search?q=%s");
});

test("frameWindow keeps the size and position; unknown window → same reference", () => {
  expect(fen().frame).toBeNull();
  ag({ type: "frameWindow", id: F, frame: { x: 10, y: 20, width: 800, height: 600 } });
  expect(fen().frame).toEqual({ x: 10, y: 20, width: 800, height: 600 });
  const before = e;
  expect(apply(e, { type: "frameWindow", id: "inconnue", frame: { x: 0, y: 0, width: 1, height: 1 } }, genId)).toBe(before);
});

test("updateTab with no change → same reference (nothing to rebroadcast)", () => {
  const a = open("https://a.test/");
  ag({ type: "updateTab", id: a, fields: { title: "A", loading: true } });
  const before = e;
  expect(apply(e, { type: "updateTab", id: a, fields: { title: "A", loading: true } }, genId)).toBe(before);
});

test("updateTab with no change copies nothing", () => {
  const a = open("https://a.test/");
  ag({ type: "updateTab", id: a, fields: { title: "A" } });
  const clone = vi.spyOn(globalThis, "structuredClone");
  try {
    expect(apply(e, { type: "updateTab", id: a, fields: { title: "A" } }, genId)).toBe(e);
    expect(clone).not.toHaveBeenCalled();
  } finally {
    clone.mockRestore();
  }
});

test("updateTab only touches the given fields; unknown id → same reference", () => {
  const a = open("https://a.test/");
  ag({ type: "updateTab", id: a, fields: { title: "A", loading: true } });
  expect(e.tabs[a]).toMatchObject({ title: "A", loading: true, url: "https://a.test/" });
  for (const action of [
    { type: "updateTab", id: "inconnu", fields: { title: "x" } },
    { type: "closeTab", id: "inconnu" },
    { type: "activateTab", id: "inconnu" },
    { type: "openTab", windowId: "inconnue", url: "https://x.test/" },
    { type: "activateSpace", windowId: F, id: "inconnu" },
    { type: "openFavorite", windowId: F, kind: "essential", id: "inconnu" },
  ] as Action[]) {
    const before = e;
    ag(action);
    expect(e, action.type).toBe(before);
  }
});

test("appliquer never mutates the input state", () => {
  const a = open("https://a.test/");
  deepFreeze(e);
  expect(() => {
    ag({ type: "openTab", windowId: F, url: "https://b.test/" });
    ag({ type: "pinTab", id: a });
    ag({ type: "createSpace", name: "B", icon: "💼", private: false, profile: "default", windowId: F });
    ag({ type: "closeTab", id: a });
  }).not.toThrow();
});

test("showBlankPage: the space no longer has an active tab, its tabs remain", () => {
  const a = open("https://a.fr");
  ag({ type: "showBlankPage", windowId: F });
  expect(active()).toBeNull();
  expect(order()).toEqual([a]);
});

test("closeWindow: its tabs (all spaces) move to the remaining window, after its own, in order", () => {
  const a = open("https://a.fr");
  ag({ type: "openWindow", id: "F2" });
  ag({ type: "openTab", windowId: "F2", url: "https://x.fr" });
  ag({ type: "openTab", windowId: "F2", url: "https://x2.fr" });
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: "F2" });
  ag({ type: "openTab", windowId: "F2", url: "https://y.fr" });
  const urls = (ids: string[] | undefined) => (ids ?? []).map((id) => e.tabs[id]!.url);
  ag({ type: "closeWindow", id: "F2" });
  expect(Object.values(e.tabs).every((o) => o.windowId === F)).toBe(true);
  expect(urls(order())).toEqual(["https://a.fr", "https://x.fr", "https://x2.fr"]);
  expect(urls(fen().order[e.spaces[1]!.id])).toEqual(["https://y.fr"]);
  expect(fen().recentlyClosed).toEqual([]);
});

test("chooseAgentProfile changes the setting (claude by default)", () => {
  expect(e.settings.agentProfile).toBe("claude");
  ag({ type: "chooseAgentProfile", profile: "autre" });
  expect(e.settings.agentProfile).toBe("autre");
});

test("agentPanelWidth: 420 by default, kept, clamped between 280 and 1000", () => {
  expect(e.settings.agentPanelWidth).toBe(420);
  ag({ type: "agentPanelWidth", width: 612.4 });
  expect(e.settings.agentPanelWidth).toBe(612);
  ag({ type: "agentPanelWidth", width: 50 });
  expect(e.settings.agentPanelWidth).toBe(280);
  ag({ type: "agentPanelWidth", width: 5000 });
  expect(e.settings.agentPanelWidth).toBe(1000);
});

test("updateTab: a sound or playback set to null on a tab that never had one changes nothing", () => {
  const a = open("https://music.example/");
  const before = e;
  ag({ type: "updateTab", id: a, fields: { sound: null, playback: null } });
  expect(e).toBe(before);
  ag({ type: "updateTab", id: a, fields: { sound: "playing", playback: "playing" } });
  expect([e.tabs[a]!.sound, e.tabs[a]!.playback]).toEqual(["playing", "playing"]);
});

test("setCall sets and clears a tab's call; the same state or an unknown tab changes nothing", () => {
  const a = open("https://meet.example/");
  ag({ type: "setCall", id: a, call: { mic: true, camera: false } });
  expect(e.tabs[a]!.call).toEqual({ mic: true, camera: false });
  const before = e;
  ag({ type: "setCall", id: a, call: { mic: true, camera: false } });
  ag({ type: "setCall", id: "unknown", call: { mic: true, camera: true } });
  expect(e).toBe(before);
  ag({ type: "setCall", id: a, call: null });
  expect(e.tabs[a]!.call).toBeUndefined();
});

test("sidebarWidth: 240 by default, kept, clamped between 180 and 480", () => {
  expect(e.settings.sidebarWidth).toBe(240);
  ag({ type: "sidebarWidth", width: 312.4 });
  expect(e.settings.sidebarWidth).toBe(312);
  ag({ type: "sidebarWidth", width: 50 });
  expect(e.settings.sidebarWidth).toBe(180);
  ag({ type: "sidebarWidth", width: 5000 });
  expect(e.settings.sidebarWidth).toBe(480);
});

test("openApps reuses the window's existing tab", () => {
  open("https://a.test/");
  ag({ type: "openApps", windowId: F });
  const pages = () => Object.values(e.tabs).filter((o) => o.url === URL_APPLICATIONS);
  expect(pages()).toHaveLength(1);
  const page = pages()[0]!;
  expect(page).toMatchObject({ title: "Applications", spaceId: P });
  expect(active()).toBe(page.id);
  // Already displayed: nothing changes.
  const before = e;
  ag({ type: "openApps", windowId: F });
  expect(e).toBe(before);
  // Another tab in front: go back to the page instead of opening a second one.
  open("https://b.test/");
  ag({ type: "openApps", windowId: F });
  expect(pages()).toHaveLength(1);
  expect(active()).toBe(page.id);
  // Open in space A, active space B: a new tab in B, the window stays in B.
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const b = fen().activeSpace;
  expect(b).not.toBe(P);
  ag({ type: "openApps", windowId: F });
  expect(pages()).toHaveLength(2);
  expect(fen().activeSpace).toBe(b);
  expect(e.tabs[active(b)!]).toMatchObject({ url: URL_APPLICATIONS, spaceId: b });
});

test("openSettings opens or activates the Réglages page, once for the window", () => {
  expect(URL_SETTINGS).toBe("ressac://settings");
  open("https://a.test/");
  ag({ type: "openSettings", windowId: F });
  const pages = () => Object.values(e.tabs).filter((o) => o.url === URL_SETTINGS);
  expect(pages()).toHaveLength(1);
  const page = pages()[0]!;
  expect(page).toMatchObject({ title: "Settings", spaceId: P });
  expect(active()).toBe(page.id);
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  ag({ type: "openSettings", windowId: F });
  expect(pages()).toHaveLength(2);
  expect(fen().activeSpace).not.toBe(P);
});

test("chooseCodexEngine changes the setting; the same engine again changes nothing; a bad model is refused by the schema", () => {
  const api = { ...e.settings.codexEngine, kind: "api" as const };
  ag({ type: "chooseCodexEngine", engine: api });
  expect(e.settings.codexEngine.kind).toBe("api");
  const before = e;
  ag({ type: "chooseCodexEngine", engine: { ...api } });
  expect(e).toBe(before);
  expect(SchemaAction.safeParse({ type: "chooseCodexEngine", engine: { ...api, apiModel: "a b" } }).success).toBe(false);
});

test("openWorkflow opens a titled ressac://workflow/<id> tab, then returns to it instead of opening a second one", () => {
  open("https://a.test/");
  ag({ type: "openWorkflow", windowId: F, id: "meteo", name: "Météo" });
  const pages = (id = "meteo") => Object.values(e.tabs).filter((o) => o.url === urlWorkflow(id) && o.spaceId === P);
  expect(pages()).toHaveLength(1);
  const page = pages()[0]!;
  expect(page).toMatchObject({ url: "ressac://workflow/meteo", title: "Workflow — Météo", spaceId: P });
  expect(active()).toBe(page.id);
  const before = e;
  ag({ type: "openWorkflow", windowId: F, id: "meteo", name: "Météo" });
  expect(e).toBe(before);
  open("https://b.test/");
  ag({ type: "openWorkflow", windowId: F, id: "meteo", name: "Météo" });
  expect(pages()).toHaveLength(1);
  expect(active()).toBe(page.id);
  // From another space: its own page there, the window stays in that space.
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  ag({ type: "openWorkflow", windowId: F, id: "meteo", name: "Météo" });
  expect(Object.values(e.tabs).filter((o) => o.url === urlWorkflow("meteo"))).toHaveLength(2);
  expect(fen().activeSpace).not.toBe(P);
  ag({ type: "activateSpace", windowId: F, id: P });
  // Another widget: its own page.
  ag({ type: "openWorkflow", windowId: F, id: "actus", name: "Actus" });
  expect(pages("actus")).toHaveLength(1);
  expect(pages()).toHaveLength(1);
  // The widget renamed: back to the same page, and its title follows.
  ag({ type: "openWorkflow", windowId: F, id: "meteo", name: "Météo de Lyon" });
  expect(pages()).toHaveLength(1);
  expect(pages()[0]).toMatchObject({ id: page.id, title: "Workflow — Météo de Lyon" });
});

test("openAction opens a ressac://action/<id> tab titled with the name, then returns to it instead of opening a second one", () => {
  open("https://a.test/");
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab" });
  const pages = () => Object.values(e.tabs).filter((o) => o.url.startsWith("ressac://action/gitlab"));
  expect(pages()).toHaveLength(1);
  const page = pages()[0]!;
  expect(page).toMatchObject({ url: urlAction("gitlab"), title: "GitLab", spaceId: P });
  expect(active()).toBe(page.id);
  const before = e;
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab" });
  expect(e).toBe(before);
  open("https://b.test/");
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab" });
  expect(pages()).toHaveLength(1);
  expect(active()).toBe(page.id);
  // Another action: its own page.
  ag({ type: "openAction", windowId: F, id: "meteo", name: "Météo" });
  expect(Object.values(e.tabs).filter((o) => o.url === urlAction("meteo"))).toHaveLength(1);
});

test("openAction looks only in the active space; with execution, changes its URL", () => {
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab" });
  const page = Object.keys(e.tabs).at(-1)!;
  // Open in space A, active space B: a new tab in B, the window stays in B.
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default", windowId: F });
  const b = fen().activeSpace;
  expect(b).not.toBe(P);
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab" });
  expect(Object.keys(e.tabs)).toHaveLength(2);
  expect(fen().activeSpace).toBe(b);
  expect(e.tabs[active(b)!]).toMatchObject({ url: urlAction("gitlab"), spaceId: b });
  ag({ type: "activateSpace", windowId: F, id: P });
  open("https://b.test/");
  const ex = "2026-10-31T10-00-00-000Z";
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab", run: ex });
  expect(Object.values(e.tabs).filter((o) => o.spaceId === P && o.url.startsWith("ressac://action/"))).toHaveLength(1);
  expect(fen().activeSpace).toBe(P);
  expect(active()).toBe(page);
  expect(e.tabs[page]).toMatchObject({ url: urlAction("gitlab", ex), title: "GitLab" });
  // The tab shows a specific run: it stays the action's tab (same id), the name follows.
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "Mes tickets" });
  expect(Object.values(e.tabs).filter((o) => o.spaceId === P && o.url.startsWith("ressac://action/"))).toHaveLength(1);
  expect(e.tabs[page]).toMatchObject({ url: urlAction("gitlab", ex), title: "Mes tickets" });
  // Invalid run: refused by the schema, never a URL.
  expect(SchemaAction.safeParse({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab", run: "./" }).success).toBe(false);
  expect(SchemaAction.safeParse({ type: "openAction", windowId: F, id: "../x", name: "GitLab" }).success).toBe(false);
});

test("openAction neither opens nor finds anything in a private space, and never leaves it", () => {
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab" });
  ag({ type: "createSpace", name: "Banque", icon: "🏦", private: true, profile: "new", windowId: F });
  const before = e;
  ag({ type: "openAction", windowId: F, id: "gitlab", name: "GitLab" });
  ag({ type: "openAction", windowId: F, id: "meteo", name: "Météo" });
  expect(e).toBe(before);
});

const R1 = "0b6f4a52-3c1d-4e8f-9a7b-2c5d6e7f8a90";
const R2 = "1c7a5b63-4d2e-4f90-8b8c-3d6e7f809ba1";

test("recapOfUrl: the id of a ressac://recap/<id> tab, null for anything else", () => {
  expect(urlRecap(R1)).toBe(`ressac://recap/${R1}`);
  expect(recapOfUrl(urlRecap(R1))).toBe(R1);
  expect(recapOfUrl("ressac://recap/../x")).toBeNull();
  expect(recapOfUrl(`ressac://recap/${R1}/x`)).toBeNull();
  expect(recapOfUrl(urlAction("gitlab"))).toBeNull();
  expect(recapOfUrl(`https://a.test/ressac://recap/${R1}`)).toBeNull();
});

test("openRecap opens an active ✦ tab titled with the recap, then reuses it (any window), its title following", () => {
  open("https://a.test/");
  ag({ type: "openRecap", windowId: F, id: R1, title: "Sommets" });
  const tabs = () => Object.values(e.tabs).filter((o) => recapOfUrl(o.url) === R1);
  expect(tabs()).toHaveLength(1);
  const tab = tabs()[0]!;
  expect(tab).toMatchObject({ url: urlRecap(R1), title: "Sommets", spaceId: P, openedByAgent: true });
  expect(active()).toBe(tab.id);
  open("https://b.test/");
  // Asked from another window: the tab that already shows it is reused and activated, renamed.
  ag({ type: "openWindow", id: "F2" });
  ag({ type: "openRecap", windowId: "F2", id: R1, title: "Sommets des Pyrénées" });
  expect(tabs()).toHaveLength(1);
  expect(active()).toBe(tab.id);
  expect(e.tabs[tab.id]!.title).toBe("Sommets des Pyrénées");
  const before = e;
  ag({ type: "openRecap", windowId: F, id: R1, title: "Sommets des Pyrénées" });
  expect(e).toBe(before);
  // Another recap: its own tab.
  ag({ type: "openRecap", windowId: F, id: R2, title: "Refuges" });
  expect(Object.values(e.tabs).filter((o) => o.url === urlRecap(R2))).toHaveLength(1);
  expect(SchemaAction.safeParse({ type: "openRecap", windowId: F, id: "../x", title: "X" }).success).toBe(false);
});

test("openRecap tags its tab with the calling discussion; shown again from another one, it moves to that one", () => {
  ag({ type: "openRecap", windowId: F, id: R1, title: "Sommets", chat: "c1" });
  const tab = () => Object.values(e.tabs).find((o) => recapOfUrl(o.url) === R1)!;
  expect(tab().chat).toBe("c1");
  ag({ type: "openRecap", windowId: F, id: R1, title: "Sommets", chat: "c2" });
  expect(tab().chat).toBe("c2");
  // Re-shown with no discussion known (a live update): the tag stays.
  ag({ type: "openRecap", windowId: F, id: R1, title: "Sommets" });
  expect(tab().chat).toBe("c2");
});

test("openRecap opens nothing in a private space, and never reuses a tab moved there", () => {
  ag({ type: "openRecap", windowId: F, id: R1, title: "Sommets" });
  const tab = Object.keys(e.tabs).at(-1)!;
  ag({ type: "createSpace", name: "Banque", icon: "🏦", private: true, profile: "new", windowId: F });
  const bank = fen().activeSpace;
  const before = e;
  ag({ type: "openRecap", windowId: F, id: R1, title: "Sommets" });
  ag({ type: "openRecap", windowId: F, id: R2, title: "Refuges" });
  expect(e).toBe(before);
  ag({ type: "moveTabToSpace", id: tab, spaceId: bank });
  ag({ type: "activateSpace", windowId: F, id: P });
  ag({ type: "openRecap", windowId: F, id: R1, title: "Sommets" });
  const tabs = Object.values(e.tabs).filter((o) => o.url === urlRecap(R1));
  expect(tabs.map((o) => o.spaceId).sort()).toEqual([P, bank].sort());
  expect(e.tabs[active()!]).toMatchObject({ url: urlRecap(R1), spaceId: P });
});

test("openActions opens the single « Actions » page, then returns to it", () => {
  ag({ type: "openActions", windowId: F });
  const pages = () => Object.values(e.tabs).filter((o) => o.url === URL_ACTIONS);
  expect(pages()).toHaveLength(1);
  expect(pages()[0]).toMatchObject({ title: "Actions" });
  open("https://b.test/");
  ag({ type: "openActions", windowId: F });
  expect(pages()).toHaveLength(1);
  expect(active()).toBe(pages()[0]!.id);
});

test("openWorkflow of an action opens ressac://workflow/action/<id>", () => {
  ag({ type: "openWorkflow", windowId: F, id: "gitlab", name: "GitLab", owner: "action" });
  expect(Object.values(e.tabs)[0]).toMatchObject({ url: "ressac://workflow/action/gitlab", title: "Workflow — GitLab" });
  ag({ type: "openWorkflow", windowId: F, id: "gitlab", name: "GitLab" });
  expect(Object.values(e.tabs).map((o) => o.url)).toEqual(["ressac://workflow/action/gitlab", urlWorkflow("gitlab")]);
});

test("profilesInUse: by identifier, spaces included", () => {
  const copy = structuredClone(e);
  copy.spaces[0]!.profile = "autre";
  expect(profilesInUse(copy)).toEqual(new Set(["default", "autre"]));
});

test("permissionProfiles: the profiles in use and each app essential's own", () => {
  ag({ type: "placeSite", id: "whatsapp", url: "https://web.whatsapp.com/", placement: "essentials" });
  expect(permissionProfiles(e)).toEqual(new Set(["default", "site-whatsapp"]));
});

// Plan 17, task 11: a project's review page.
test("openReview opens ressac://review/app-essai titled « Relecture — Essai »; a second call returns to the same tab", async () => {
  const { reviewUrl } = await import("../../shared/model");
  ag({ type: "openReview", windowId: F, project: "app-essai", name: "Essai" });
  const pages = () => Object.values(e.tabs).filter((o) => o.url === "ressac://review/app-essai");
  expect(pages()).toHaveLength(1);
  expect(pages()[0]).toMatchObject({ title: "Review — Essai" });
  expect(reviewUrl("app-essai")).toBe("ressac://review/app-essai");
  open("https://b.test/");
  ag({ type: "openReview", windowId: F, project: "app-essai", name: "Essai" });
  expect(pages()).toHaveLength(1);
  expect(active()).toBe(pages()[0]!.id);
  expect(SchemaAction.safeParse({ type: "openReview", windowId: F, project: "../x", name: "x" }).success).toBe(false);
});

test("reviewUrlProject refuses ressac://review/../x and ressac://review/app-", async () => {
  const { reviewUrlProject } = await import("../../shared/model");
  const { PROJECT_ID } = await import("@ressac/kernel");
  expect(reviewUrlProject("ressac://review/../x")).toBeNull();
  expect(reviewUrlProject("ressac://review/app-")).toBeNull();
  expect(reviewUrlProject("ressac://review/app-essai/x")).toBeNull();
  expect(reviewUrlProject("ressac://apps")).toBeNull();
  expect(reviewUrlProject("ressac://review/app-essai")).toBe("app-essai");
  expect(reviewUrlProject("ressac://review/ext-0123456789abcdef")).toBe("ext-0123456789abcdef");
  // The UI copies follow the kernel.
  const { NOT_DISPLAYABLE } = await import("../../shared/model");
  const { BINARY_FILE, FILE_TOO_BIG } = await import("@ressac/kernel");
  expect(NOT_DISPLAYABLE).toEqual({ binary: BINARY_FILE, "too-big": FILE_TOO_BIG });
  const { PAGE_LINE_CHANGED } = await import("../../shared/model");
  const { LINE_CHANGED } = await import("@ressac/kernel");
  expect(PAGE_LINE_CHANGED).toBe(LINE_CHANGED);
  for (const p of ["app-essai", "app-.x", "ext-0123456789abcdef", "ext-0123", "demo-15283", "demo-", "app-a/b", "site-tuning", "site-", "site-A", "site-../x"])
    expect(reviewUrlProject(`ressac://review/${p}`) !== null).toBe(PROJECT_ID.test(p));
});

test("createSpace without aura gives aube; updateSpace of the aura alone is a change", () => {
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "default" });
  const id = e.spaces[1]!.id;
  expect(e.spaces[1]!.aura).toBe("aube");
  const before = e;
  ag({ type: "updateSpace", id, name: "Boulot", icon: "💼", private: false, profile: "default", aura: "braise" });
  expect(e).not.toBe(before);
  expect(e.spaces[1]!.aura).toBe("braise");
});

test("updateSpace without aura keeps a non-default aura; the same aura again changes nothing", () => {
  ag({ type: "updateSpace", id: P, name: "Perso", icon: "🏠", private: false, profile: "default", aura: "lagon" });
  ag({ type: "updateSpace", id: P, name: "Maison", icon: "🏠", private: false, profile: "default" });
  expect(e.spaces[0]).toMatchObject({ name: "Maison", aura: "lagon" });
  const before = e;
  ag({ type: "updateSpace", id: P, name: "Maison", icon: "🏠", private: false, profile: "default", aura: "lagon" });
  expect(e).toBe(before);
});

test("AI actions", () => {
  e = initialState(genId);
  ag({ type: "finishOnboarding", ai: false });
  expect(e.settings.aiEnabled).toBe(false);
  expect(e.settings.onboarded).toBe(true);
  ag({ type: "finishOnboarding" });
  expect(e.settings.aiEnabled).toBe(false);
  // « Oui » in the welcome: AI on at once, and finishing the welcome ends the setup.
  ag({ type: "enableAi" });
  ag({ type: "finishOnboarding", ai: true });
  expect([e.settings.aiEnabled, e.aiSetup]).toEqual([true, false]);
  ag({ type: "enableAi" });
  expect([e.settings.aiEnabled, e.aiSetup]).toEqual([true, true]);
  ag({ type: "finishAiSetup" });
  expect(e.aiSetup).toBe(false);
  const before = e;
  ag({ type: "enableAi" });
  expect(e).not.toBe(before);
  expect(e.aiSetup).toBe(true);
  e.windows[0]!.agentPanelOpen = true;
  ag({ type: "disableAi" });
  expect([e.settings.aiEnabled, e.aiSetup]).toEqual([false, false]);
  expect(e.windows.every((f) => !f.agentPanelOpen)).toBe(true);
});

test("onboarding actions and hints", () => {
  e = initialState(genId);
  expect(e.settings.onboarded).toBe(false);
  const changed = (a: Action) => {
    const before = e;
    ag(a);
    return e !== before;
  };
  expect(changed({ type: "finishOnboarding" })).toBe(true);
  expect(e.settings.onboarded).toBe(true);
  expect(changed({ type: "finishOnboarding" })).toBe(false);
  ag({ type: "replayOnboarding" });
  expect([e.settings.onboarded, e.welcomeReplay]).toEqual([false, true]);
  ag({ type: "finishOnboarding" });
  expect(e.welcomeReplay).toBe(false);
  ag({ type: "replayOnboarding" });
  expect(changed({ type: "markHintSeen", id: "agent" })).toBe(true);
  expect(changed({ type: "markHintSeen", id: "agent" })).toBe(false);
  expect(e.settings.hints.seen).toEqual(["agent"]);
  expect(SchemaAction.safeParse({ type: "markHintSeen", id: "autre" }).success).toBe(false);
  ag({ type: "setHintsEnabled", enabled: false });
  expect(e.settings.hints.enabled).toBe(false);
});

test("setSidebarSide stores the side; the same one changes nothing", () => {
  e = initialState(genId);
  expect(e.settings.sidebarSide).toBe("left");
  ag({ type: "setSidebarSide", side: "right" });
  expect(e.settings.sidebarSide).toBe("right");
  const before = e;
  ag({ type: "setSidebarSide", side: "right" });
  expect(e).toBe(before);
  expect(SchemaAction.safeParse({ type: "setSidebarSide", side: "top" }).success).toBe(false);
});

test("setVimMode toggles the vim keys", () => {
  e = initialState(genId);
  expect(e.settings.vimMode).toBe(false);
  ag({ type: "setVimMode", enabled: true });
  expect(e.settings.vimMode).toBe(true);
  const before = e;
  ag({ type: "setVimMode", enabled: true });
  expect(e).toBe(before);
});

test("setExtensionQuarantine: on by default, turned off and on", () => {
  e = initialState(genId);
  expect(e.settings.extensionQuarantine).toBe(true);
  ag({ type: "setExtensionQuarantine", enabled: false });
  expect(e.settings.extensionQuarantine).toBe(false);
  const before = e;
  ag({ type: "setExtensionQuarantine", enabled: false });
  expect(e).toBe(before);
});

test("setAuraMotion turns the aura's drift off and on, and notes the user's choice", () => {
  e = initialState(genId);
  expect(e.settings).toMatchObject({ auraMotion: true, auraMotionChosen: false });
  ag({ type: "setAuraMotion", enabled: false });
  expect(e.settings).toMatchObject({ auraMotion: false, auraMotionChosen: true });
  const before = e;
  ag({ type: "setAuraMotion", enabled: false });
  expect(e).toBe(before);
  // Turning on an aura a small Mac stilled by default is a choice too.
  e = { ...e, settings: { ...e.settings, auraMotion: true, auraMotionChosen: false } };
  ag({ type: "setAuraMotion", enabled: true });
  expect(e.settings.auraMotionChosen).toBe(true);
});

test("save memory at launch: on by default on a small Mac only; essentials not shown wait unloaded; an unchosen aura follows", () => {
  const id = open("https://mail.test/");
  ag({ type: "addEssential", id });
  const other = open("https://other.test/");
  const fav = e.essentials[0]!.id;
  ag({ type: "openWindow", id: "F2" });
  // A big Mac: nothing changes.
  expect(memorySession(e, false)).toBe(e);
  const lazy = memorySession(e, true);
  expect(lazy.settings).toMatchObject({ saveMemory: true, saveMemoryChosen: false, auraMotion: false });
  const essentials = Object.values(lazy.tabs).filter((o) => o.link?.id === fav);
  expect(essentials).toHaveLength(2);
  expect(essentials.every((o) => o.unloaded)).toBe(true);
  expect(lazy.tabs[other]!.unloaded).toBeUndefined();
  // Shown, an essential loads; unloaded, it loads again when displayed.
  ag({ type: "activateTab", id });
  expect(memorySession(e, true).tabs[id]!.unloaded).toBeUndefined();
  e = lazy;
  ag({ type: "activateTab", id });
  expect(e.tabs[id]!.unloaded).toBeUndefined();
  // The user's choice wins over the Mac, both ways; a chosen aura too.
  const off = { ...e, settings: { ...e.settings, saveMemory: false, saveMemoryChosen: true, auraMotion: true, auraMotionChosen: true } };
  expect(memorySession(off, true)).toBe(off);
  const on = { ...e, tabs: Object.fromEntries(Object.entries(e.tabs).filter(([, o]) => !o.link || o.id === id)), settings: { ...e.settings, saveMemory: true, saveMemoryChosen: true, auraMotion: true, auraMotionChosen: true } };
  expect(memorySession(on, false)).toBe(on);
});

test("keep loaded: a messaging or calendar host allowed to notify by default, the user's choice wins; kept essentials never wait lazy", () => {
  const f = (url: string, keepLoaded?: boolean) => ({ url, ...(keepLoaded === undefined ? {} : { keepLoaded }) });
  const listed = ["https://web.whatsapp.com/", "https://mail.google.com/mail/u/0/", "https://acme.slack.com/", "https://app.slack.com/client", "https://outlook.office.com/mail/"];
  expect(listed.map((u) => keepsLoaded(f(u), true))).toEqual([true, true, true, true, true]);
  // Not allowed to notify (or not known yet): nothing to keep it for.
  expect(listed.map((u) => keepsLoaded(f(u), false)).concat(keepsLoaded(f(listed[0]!), undefined))).toEqual([false, false, false, false, false, false]);
  expect(["https://www.google.com/", "https://slack.com.evil.test/", "https://whatsapp.com/", "pas une url"].map((u) => keepsLoaded(f(u), true))).toEqual([false, false, false, false]);
  // The user's choice wins, permission or not.
  expect([keepsLoaded(f("https://web.whatsapp.com/", false), true), keepsLoaded(f("https://example.com/", true), false)]).toEqual([false, true]);
  expect(keepsLoaded(f("http://chat.test/"), true, ["chat.test"])).toBe(true);
  // At launch while saving memory: the kept one stays, the other waits.
  const chat = open("https://web.whatsapp.com/");
  ag({ type: "addEssential", id: chat });
  const doc = open("https://docs.test/");
  ag({ type: "addEssential", id: doc });
  ag({ type: "openTab", windowId: F, url: "https://other.test/", activate: true });
  // Not allowed to notify: it waits too.
  expect(memorySession(e, true).tabs[chat]!.unloaded).toBe(true);
  e = { ...e, tabs: { ...e.tabs, [chat]: { ...e.tabs[chat]!, notifies: true }, [doc]: { ...e.tabs[doc]!, notifies: true } } };
  const lazy = memorySession(e, true);
  expect([lazy.tabs[chat]!.unloaded, lazy.tabs[doc]!.unloaded]).toEqual([undefined, true]);
  // Kept by the user: saved on the essential, and a lazy one loads now.
  e = lazy;
  const docFav = e.tabs[doc]!.link!.id;
  ag({ type: "setKeepLoaded", favoriteId: docFav, keep: true });
  expect(e.essentials.find((x) => x.id === docFav)!.keepLoaded).toBe(true);
  expect(e.tabs[doc]!.unloaded).toBeUndefined();
  const before = e;
  ag({ type: "setKeepLoaded", favoriteId: docFav, keep: true });
  expect(e).toBe(before);
  ag({ type: "setKeepLoaded", favoriteId: e.tabs[chat]!.link!.id, keep: false });
  expect(memorySession(e, true).tabs[chat]!.unloaded).toBe(true);
});

test("a kept essential stays loaded in the first window only; the others' copies wait", () => {
  const chat = open("https://web.whatsapp.com/");
  ag({ type: "addEssential", id: chat });
  ag({ type: "openWindow", id: "F2" });
  const fav = e.tabs[chat]!.link!.id;
  const copy = Object.values(e.tabs).find((o) => o.link?.id === fav && o.windowId === "F2")!;
  ag({ type: "openTab", windowId: F, url: "https://other.test/", activate: true });
  e = { ...e, tabs: Object.fromEntries(Object.entries(e.tabs).map(([id, o]) => [id, o.link ? { ...o, notifies: true } : o])) };
  expect([keptLoaded(e, e.tabs[chat]!), keptLoaded(e, e.tabs[copy.id]!)]).toEqual([true, false]);
  const lazy = memorySession(e, true);
  expect([lazy.tabs[chat]!.unloaded, lazy.tabs[copy.id]!.unloaded]).toEqual([undefined, true]);
  // The first window closed: the next one holds it.
  ag({ type: "closeWindow", id: F } as Action);
  expect(keptLoaded(e, e.tabs[copy.id]!)).toBe(true);
});

test("setSaveMemory notes the choice; an aura the user never set follows it", () => {
  e = initialState(genId);
  ag({ type: "setSaveMemory", enabled: true });
  expect(e.settings).toMatchObject({ saveMemory: true, saveMemoryChosen: true, auraMotion: false, auraMotionChosen: false });
  ag({ type: "setSaveMemory", enabled: false });
  expect(e.settings).toMatchObject({ saveMemory: false, auraMotion: true });
  ag({ type: "setAuraMotion", enabled: false });
  ag({ type: "setSaveMemory", enabled: true });
  ag({ type: "setSaveMemory", enabled: false });
  expect(e.settings.auraMotion).toBe(false);
  const before = e;
  ag({ type: "setSaveMemory", enabled: false });
  expect(e).toBe(before);
});

test("chooseWriter keeps Claude, Codex, « Votre modèle » or null (Automatique); the IPC schema refuses any other", () => {
  e = initialState(genId);
  expect(e.settings.writer).toBeNull();
  ag({ type: "chooseWriter", writer: "own" });
  expect(e.settings.writer).toBe("own");
  ag({ type: "chooseWriter", writer: null });
  expect(e.settings.writer).toBeNull();
  for (const writer of ["claude", "codex", "own", null]) expect(SchemaAction.safeParse({ type: "chooseWriter", writer }).success).toBe(true);
  for (const writer of ["gemma", "", undefined]) expect(SchemaAction.safeParse({ type: "chooseWriter", writer }).success).toBe(false);
});

test("chooseWriterModel keeps « Votre modèle »'s writing model, the agent's model untouched; the IPC schema refuses a bad name", () => {
  e = initialState(genId);
  expect(e.settings.writerModel).toBe("");
  const own = e.settings.ownEngine;
  ag({ type: "chooseWriterModel", model: "ornith:9b" });
  expect(e.settings.writerModel).toBe("ornith:9b");
  expect(e.settings.ownEngine).toEqual(own);
  ag({ type: "chooseWriterModel", model: "" });
  expect(e.settings.writerModel).toBe("");
  expect(SchemaAction.safeParse({ type: "chooseWriterModel", model: "bad name!" }).success).toBe(false);
});

test("chooseMachineIdle keeps one of the four delays; the IPC schema refuses any other", () => {
  e = initialState(genId);
  expect(e.settings.machineIdleMinutes).toBe(5);
  ag({ type: "chooseMachineIdle", minutes: 30 });
  expect(e.settings.machineIdleMinutes).toBe(30);
  for (const minutes of [5, 15, 30, 60]) expect(SchemaAction.safeParse({ type: "chooseMachineIdle", minutes }).success).toBe(true);
  for (const minutes of [0, 10, 120, "30", null]) expect(SchemaAction.safeParse({ type: "chooseMachineIdle", minutes }).success).toBe(false);
  for (const minutes of [10, "30"]) expect(MachineIdleSchema.safeParse(minutes).success).toBe(false); // the host's own check
});

test("chooseChatModel stores the engine's default model for new discussions; the IPC schema refuses a flag", () => {
  e = initialState(genId);
  expect(e.settings.chatModels).toEqual({ claude: "", codex: "" });
  ag({ type: "chooseChatModel", engine: "codex", model: "gpt-5.4" });
  expect(e.settings.chatModels).toEqual({ claude: "", codex: "gpt-5.4" });
  const before = e;
  ag({ type: "chooseChatModel", engine: "codex", model: "gpt-5.4" });
  expect(e).toBe(before);
  for (const model of ["--dangerously-skip-permissions", "a b", 3]) expect(SchemaAction.safeParse({ type: "chooseChatModel", engine: "claude", model }).success).toBe(false);
  expect(SchemaAction.safeParse({ type: "chooseChatModel", engine: "own", model: "m" }).success).toBe(false);
});

test("shortcut actions store, refuse and reset bindings", () => {
  e = initialState(genId);
  const changed = (a: Action) => {
    const before = e;
    ag(a);
    return e !== before;
  };
  const k = { key: "k", shift: false, alt: false, ctrl: false, meta: true };
  expect(changed({ type: "setShortcut", id: "agent", binding: k })).toBe(true);
  expect(e.settings.shortcuts.agent).toEqual(k);
  expect(changed({ type: "setShortcut", id: "agent", binding: k })).toBe(false);
  expect(changed({ type: "setShortcut", id: "agent", binding: { ...k, key: "c" } })).toBe(false);
  expect(changed({ type: "setShortcut", id: "history", binding: k })).toBe(false);
  expect(SchemaAction.safeParse({ type: "setShortcut", id: "nope", binding: k }).success).toBe(false);
  expect(changed({ type: "resetShortcut", id: "agent" })).toBe(true);
  expect(changed({ type: "resetShortcut", id: "agent" })).toBe(false);
  ag({ type: "setShortcut", id: "agent", binding: k });
  expect(changed({ type: "resetShortcuts" })).toBe(true);
  expect(e.settings.shortcuts).toEqual({});
  expect(changed({ type: "resetShortcuts" })).toBe(false);
});

test("chooseClaudeEngine stores a new engine; an equal one changes nothing", () => {
  const before = e;
  ag({ type: "chooseClaudeEngine", engine: { ...e.settings.claudeEngine } });
  expect(e).toBe(before);
  const ollama = { ...e.settings.claudeEngine, kind: "ollama" as const, ollamaModel: "ornith:35b" };
  ag({ type: "chooseClaudeEngine", engine: ollama });
  expect(e.settings.claudeEngine).toEqual(ollama);
});

test("openTab with profile \"agent\" gives the tab that profile; tabProfile returns it whatever the space's", () => {
  const id = open("https://a.test/");
  ag({ type: "openTab", windowId: F, url: "https://b.test/", profile: AGENT_PROFILE });
  const tab = Object.values(e.tabs).find((t) => t.url === "https://b.test/")!;
  expect(tab.profile).toBe(AGENT_PROFILE);
  expect(tabProfile(e, tab)).toBe(AGENT_PROFILE);
  expect(e.tabs[id]!.profile).toBeUndefined();
});

test("a tab without profile keeps its space's", () => {
  const id = open("https://a.test/");
  expect(tabProfile(e, e.tabs[id]!)).toBe("default");
});

test("a space cannot be created with the agent's profile", () => {
  const before = e.spaces.length;
  ag({ type: "createSpace", name: "X", icon: "x", private: false, profile: AGENT_PROFILE });
  expect(e.spaces.length).toBe(before);
});

test("keepTab hands a tab the agent opened in the user's profile to the user; never one in the agent's profile", () => {
  const a = open("https://a.test/", { openedByAgent: true });
  const s = open("https://s.test/", { openedByAgent: true, profile: AGENT_PROFILE });
  ag({ type: "keepTab", id: a });
  expect(e.tabs[a]!.openedByAgent).toBe(false);
  const before = e;
  expect(apply(e, { type: "keepTab", id: a }, genId)).toBe(before);
  expect(apply(e, { type: "keepTab", id: s }, genId)).toBe(before);
  expect(apply(e, { type: "keepTab", id: "nope" }, genId)).toBe(before);
});

test("setAgentSearch sets and clears the tab's band; unknown id or no change → same reference", () => {
  const a = open("https://a.test/");
  const band = { state: "yours" as const, text: "x", pages: 2, startedAt: 5 };
  ag({ type: "setAgentSearch", id: a, band });
  expect(e.tabs[a]!.agentSearch).toEqual(band);
  const before = e;
  expect(apply(e, { type: "setAgentSearch", id: a, band: { ...band } }, genId)).toBe(before);
  expect(apply(e, { type: "setAgentSearch", id: "nope", band }, genId)).toBe(before);
  ag({ type: "setAgentSearch", id: a, band: null });
  expect(e.tabs[a]!.agentSearch).toBeUndefined();
  expect(apply(e, { type: "setAgentSearch", id: a, band: null }, genId)).toBe(e);
});

test("essentials stay loaded: a tab per window in the displayed space, again after a close, on a loaded session, never in a private space", () => {
  const id = open("https://mail.test/");
  ag({ type: "addEssential", id });
  const fav = e.essentials[0]!.id;
  const tabsOf = (w: string) => Object.values(e.tabs).filter((o) => o.windowId === w && o.link?.id === fav);
  expect(tabsOf(F).map((o) => o.id)).toEqual([id]);
  // Closed: a fresh one, in the background.
  ag({ type: "closeTab", id });
  expect(tabsOf(F)).toHaveLength(1);
  expect(tabsOf(F)[0]!.id).not.toBe(id);
  expect(e.windows[0]!.active[e.windows[0]!.activeSpace]).not.toBe(tabsOf(F)[0]!.id);
  // A second window gets its own.
  ag({ type: "openWindow", id: "F2" });
  expect(tabsOf("F2")).toHaveLength(1);
  // A session saved before this rule: its essentials get their tabs when it loads.
  const old = { ...e, tabs: Object.fromEntries(Object.entries(e.tabs).filter(([, o]) => !o.link)) };
  expect(Object.values(withEssentials(old, genId).tabs).filter((o) => o.link?.id === fav)).toHaveLength(2);
  expect(withEssentials(e, genId)).toBe(e);
  // A private space loads nothing by itself.
  ag({ type: "createSpace", name: "Secret", icon: "x", private: true, profile: "new", windowId: F });
  expect(Object.values(e.tabs).filter((o) => o.link && o.spaceId === e.windows[0]!.activeSpace)).toEqual([]);
});

test("unloadEssential: the tab stays without a page and leaves the display, a closed one is not recreated; opening the essential loads it again", () => {
  const id = open("https://mail.test/");
  ag({ type: "addEssential", id });
  const other = open("https://a.test/");
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  ag({ type: "updateTab", id, fields: { sound: "playing" } });
  ag({ type: "unloadEssential", windowId: F, favoriteId: e.essentials[0]!.id });
  expect(e.tabs[id]).toMatchObject({ unloaded: true });
  expect(e.tabs[id]!.sound).toBeUndefined();
  expect(e.windows[0]!.active[e.windows[0]!.activeSpace]).not.toBe(id);
  // Other actions leave it unloaded, and a second unload changes nothing.
  ag({ type: "activateTab", id: other });
  expect(e.tabs[id]!.unloaded).toBe(true);
  const before = e;
  ag({ type: "unloadEssential", windowId: F, favoriteId: e.essentials[0]!.id });
  expect(e).toBe(before);
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  expect(e.tabs[id]!.unloaded).toBeUndefined();
  expect(Object.values(e.tabs).filter((o) => o.link)).toHaveLength(1);
});

test("moveTabToNewWindow: the tab leaves for a new window in its space, where it is dropped; not a window's only tab, not a pinned one", () => {
  const a = open("https://a.test/");
  expect(apply(e, { type: "moveTabToNewWindow", id: a }, genId)).toBe(e); // the only tab
  const b = open("https://b.test/");
  ag({ type: "pinTab", id: a });
  expect(apply(e, { type: "moveTabToNewWindow", id: a }, genId)).toBe(e); // pinned
  const c = open("https://c.test/");
  const frame = { x: 10, y: 20, width: 800, height: 600 };
  ag({ type: "moveTabToNewWindow", id: c, windowId: "W2", frame });
  expect(order()).toEqual([b]);
  expect(active()).toBe(b);
  const to = e.windows.find((f) => f.id === "W2")!;
  expect(to).toMatchObject({ activeSpace: P, frame });
  expect(to.order[P]).toEqual([c]);
  expect(to.active[P]).toBe(c);
  expect(e.tabs[c]!.windowId).toBe("W2");
});

test("chooseAgentDomains keeps valid domains, lowercased and deduplicated, at most 100", () => {
  e = initialState(genId);
  expect(e.settings.agentDomains).toEqual([]);
  ag({ type: "chooseAgentDomains", domains: ["Exemple.com", "exemple.com", "bad domain", "*.com", "1.2.3.4", "*.a.org"] });
  expect(e.settings.agentDomains).toEqual(["exemple.com", "*.a.org"]);
  const before = e;
  ag({ type: "chooseAgentDomains", domains: ["exemple.com", "*.a.org"] });
  expect(e).toBe(before);
  ag({ type: "chooseAgentDomains", domains: Array.from({ length: 150 }, (_, i) => `d${i}.com`) });
  expect(e.settings.agentDomains).toHaveLength(100);
});

test.each(["example.com", "*.example.com", "a-b.example.co.uk", "Example.com", "example", "*.com", "1.2.3.4", "*.1.2", "example.com:443", "example.com/x", "-a.com", "a..com", "a b.com", "", `${"a".repeat(64)}.com`, `${"a".repeat(63)}.com`, `${["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(63)].join(".")}.com`])(
  "validAgentDomain agrees with the kernel on %j",
  async (d) => {
    const { validDomain } = await import("../../../../packages/kernel/src/container/workshop");
    expect(validAgentDomain(d)).toBe(validDomain(d));
  },
);

test("openTabs opens every tab in one action, in order", () => {
  ag({ type: "openTabs", tabs: [{ type: "openTab", windowId: F, url: "https://a.fr", activate: false }, { type: "openTab", windowId: F, url: "https://b.fr", activate: false }] });
  expect(order().map((id) => e.tabs[id]!.url)).toEqual(["https://a.fr", "https://b.fr"]);
});

const WA = { id: "whatsapp", url: "https://web.whatsapp.com/", title: "WhatsApp", favicon: null };
const place = (placement: "essentials" | "bar" | "none") => ag({ type: "placeSite", ...WA, placement });
const siteTabs = () => Object.values(e.tabs).filter((o) => o.link?.id === e.essentials[0]?.id);

test("placeSite essentials: one tab per window in the site's own container, whatever the spaces' profiles", () => {
  ag({ type: "createSpace", name: "Boulot", icon: "💼", private: false, profile: "new", windowId: F });
  place("essentials");
  expect(e.essentials).toEqual([{ ...WA, id: e.essentials[0]!.id, site: "whatsapp" }]);
  expect(e.siteBar).toEqual([]);
  expect(siteTabs()).toHaveLength(1);
  expect(siteTabs()[0]!.profile).toBe("site-whatsapp");
  expect(siteProfile("whatsapp")).toBe("site-whatsapp");
  expect(sitePlacement(e, "whatsapp")).toBe("essentials");
});

test("placeSite bar after essentials: the essential and its tabs are gone", () => {
  place("essentials");
  place("bar");
  expect(e.essentials).toEqual([]);
  expect(Object.values(e.tabs)).toHaveLength(0);
  expect(order()).toEqual([]);
  expect(e.siteBar).toEqual(["whatsapp"]);
  expect(sitePlacement(e, "whatsapp")).toBe("bar");
  const before = e;
  place("bar");
  expect(e).toBe(before);
});

test("placeSite essentials: an app icon over FAVICON_MAX is not kept in the state (persistence drops it too)", () => {
  ag({ type: "placeSite", ...WA, favicon: "x".repeat(FAVICON_MAX + 1), placement: "essentials" });
  expect(e.essentials[0]!.favicon).toBeNull();
});

test("placeSite none: in neither; essentials needs an http(s) address", () => {
  place("essentials");
  place("none");
  expect(e.essentials).toEqual([]);
  expect(e.siteBar).toEqual([]);
  expect(sitePlacement(e, "whatsapp")).toBe("none");
  const before = e;
  ag({ type: "placeSite", id: "whatsapp", placement: "essentials" });
  expect(e).toBe(before);
  expect(SchemaAction.safeParse({ type: "placeSite", id: "whatsapp", placement: "none" }).success).toBe(true);
  expect(SchemaAction.safeParse({ type: "placeSite", id: "Bad Id", placement: "none" }).success).toBe(false);
});

test("forgetSite: a deleted app leaves the essentials and the bar, and every tab of its container closes", () => {
  place("essentials");
  const essential = siteTabs()[0]!;
  ag({ type: "openTab", windowId: F, url: "https://lien.example/", after: essential.id, profile: "site-whatsapp" });
  ag({ type: "openTab", windowId: F, url: "https://autre.example/" });
  ag({ type: "forgetSite", id: "whatsapp" });
  expect(sitePlacement(e, "whatsapp")).toBe("none");
  expect(Object.values(e.tabs).map((o) => o.url)).toEqual(["https://autre.example/"]);
  const before = e;
  ag({ type: "forgetSite", id: "whatsapp" });
  expect(e).toBe(before);
});

test("openFavorite on an app essential from a private space shows the existing app tab", () => {
  place("essentials");
  const tab = siteTabs()[0]!.id;
  ag({ type: "createSpace", name: "Privé", icon: "🔒", private: true, profile: "default", windowId: F });
  ag({ type: "openFavorite", windowId: F, kind: "essential", id: e.essentials[0]!.id });
  expect(Object.keys(e.tabs)).toEqual([tab]);
  expect(active(fen().activeSpace)).toBe(tab);
});

test("removeEssential on an app essential: its tab joins the list in its container", () => {
  place("essentials");
  ag({ type: "removeEssential", favoriteId: e.essentials[0]!.id });
  const o = Object.values(e.tabs);
  expect(o).toHaveLength(1);
  expect(o[0]).toMatchObject({ link: null, profile: "site-whatsapp" });
  expect(order()).toEqual([o[0]!.id]);
  expect(sitePlacement(e, "whatsapp")).toBe("none");
});

test("dismissNotice: removes that notice only; an absent one changes nothing", () => {
  e = { ...e, notices: [{ id: "session-set-aside", path: "/d/session.json.corrupt" }, { id: "telemetry" }] };
  ag({ type: "dismissNotice", id: "telemetry" });
  expect(e.notices).toEqual([{ id: "session-set-aside", path: "/d/session.json.corrupt" }]);
  const before = e;
  ag({ type: "dismissNotice", id: "data-set-aside" });
  expect(e).toBe(before);
  expect(SchemaAction.safeParse({ type: "dismissNotice", id: "other" }).success).toBe(false);
});

test("showNotice: adds that notice once", () => {
  e = { ...e, notices: [] };
  ag({ type: "showNotice", id: "no-login-password" });
  expect(e.notices).toEqual([{ id: "no-login-password" }]);
  const before = e;
  ag({ type: "showNotice", id: "no-login-password" });
  expect(e).toBe(before);
});

test("showNotice: a recovery join is shown once per device, a newer device replaces it", () => {
  e = { ...e, notices: [{ id: "telemetry" }] };
  ag({ type: "showNotice", id: "sync-recovery-joined", deviceId: "r1", name: "PC" });
  const before = e;
  ag({ type: "showNotice", id: "sync-recovery-joined", deviceId: "r1", name: "PC" });
  expect(e).toBe(before);
  ag({ type: "showNotice", id: "sync-recovery-joined", deviceId: "r2", name: "Mac" });
  expect(e.notices).toEqual([{ id: "telemetry" }, { id: "sync-recovery-joined", deviceId: "r2", name: "Mac" }]);
  expect(SchemaAction.safeParse({ type: "showNotice", id: "sync-recovery-joined" }).success).toBe(false);
});

test("enableLab is refused while AI is off", () => {
  e = initialState(genId);
  const before = e;
  ag({ type: "enableLab" });
  expect(e).toBe(before);
  expect(e.settings.lab).toBe(false);
  ag({ type: "enableAi" });
  ag({ type: "enableLab" });
  expect(e.settings.lab).toBe(true);
});

test("disableLab puts the agent back in Navigateur", () => {
  e = initialState(genId);
  ag({ type: "enableAi" });
  ag({ type: "enableLab" });
  ag({ type: "chooseAgentMode", mode: "workshop" });
  expect(e.settings.agentMode).toBe("workshop");
  ag({ type: "disableLab" });
  expect([e.settings.lab, e.settings.agentMode]).toEqual([false, "browser"]);
});

test("decideLab applies once", () => {
  e = initialState(genId);
  e.settings.lab = null;
  ag({ type: "decideLab", on: true });
  expect(e.settings.lab).toBe(true);
  const before = e;
  ag({ type: "decideLab", on: false });
  expect(e).toBe(before);
  expect(e.settings.lab).toBe(true);
});

test("Atelier needs the lab", () => {
  e = initialState(genId);
  ag({ type: "enableAi" });
  const before = e;
  ag({ type: "chooseAgentMode", mode: "workshop" });
  expect(e).toBe(before);
  // Lab stored on but AI off: the effective lab is off.
  e.settings.lab = true;
  ag({ type: "disableAi" });
  const off = e;
  ag({ type: "chooseAgentMode", mode: "workshop" });
  expect(e).toBe(off);
  expect(e.settings.agentMode).toBe("browser");
});

test("applySyncedSettings keeps only synced keys and lets the schema fix bad values", () => {
  const before = e.settings.sidebarWidth;
  ag({ type: "applySyncedSettings", settings: { vimMode: true, sidebarWidth: 999, appearance: "nope" } });
  expect(e.settings.vimMode).toBe(true);
  expect(e.settings.sidebarWidth).toBe(before);
  expect(e.settings.appearance).toBe("system");
});

test("applySyncedSettings: an engine keeps this device's Ollama address, the rest arrives", () => {
  e.settings.codexEngine = { ...e.settings.codexEngine, ollamaUrl: "http://127.0.0.1:11434" };
  const mine = { claude: e.settings.claudeEngine.ollamaUrl, own: e.settings.ownEngine.ollamaUrl };
  const far = "http://10.0.0.9:11434";
  ag({
    type: "applySyncedSettings",
    settings: {
      codexEngine: { kind: "ollama", ollamaUrl: far, ollamaModel: "qwen3:8b", apiUrl: "", apiModel: "" },
      claudeEngine: { ...e.settings.claudeEngine, kind: "ollama", ollamaUrl: far },
      ownEngine: { ...e.settings.ownEngine, ollamaUrl: far, ollamaModel: "gemma3" },
    },
  });
  expect(e.settings.codexEngine).toEqual({ kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "qwen3:8b", apiUrl: "", apiModel: "" });
  expect(e.settings.claudeEngine.kind).toBe("ollama");
  expect(e.settings.claudeEngine.ollamaUrl).toBe(mine.claude);
  expect(e.settings.ownEngine.ollamaUrl).toBe(mine.own);
  expect(e.settings.ownEngine.ollamaModel).toBe("gemma3");
});

test("applySyncedSettings says synced settings arrived only when it applied one", () => {
  expect(e.syncedSettingsArrived).toBe(false);
  ag({ type: "applySyncedSettings", settings: { unknownKey: 1 } });
  expect(e.syncedSettingsArrived).toBe(false);
  ag({ type: "applySyncedSettings", settings: { engine: "google" } });
  expect(e.syncedSettingsArrived).toBe(true);
});

test("setSyncRequest shows and clears the join request", () => {
  const r = { id: "r1", name: "PC", platform: "linux" };
  ag({ type: "setSyncRequest", request: r });
  expect(e.syncRequest).toEqual(r);
  ag({ type: "setSyncRequest", request: null });
  expect(e.syncRequest).toBeNull();
});

test("applySyncedSettings: a bad agentProfile does not throw or lose the batch", () => {
  expect(() => ag({ type: "applySyncedSettings", settings: { agentProfile: "", vimMode: true } })).not.toThrow();
  expect(e.settings.vimMode).toBe(true);
  expect(e.settings.agentProfile).toBe("claude");
});

test("applySyncedSettings: aiEnabled off closes the agent panels like disableAi", () => {
  ag({ type: "enableAi" });
  fen().agentPanelOpen = true;
  ag({ type: "applySyncedSettings", settings: { aiEnabled: false } });
  expect(e.settings.aiEnabled).toBe(false);
  expect(e.aiSetup).toBe(false);
  expect(fen().agentPanelOpen).toBe(false);
});

test("applySyncedSettings: aiEnabled on starts the AI setup like enableAi", () => {
  ag({ type: "disableAi" });
  ag({ type: "applySyncedSettings", settings: { aiEnabled: true } });
  expect(e.settings.aiEnabled).toBe(true);
  expect(e.aiSetup).toBe(true);
});

test("applySyncedSettings: workshop without the lab stays browser", () => {
  ag({ type: "disableAi" });
  ag({ type: "applySyncedSettings", settings: { agentMode: "workshop" } });
  expect(e.settings.agentMode).toBe("browser");
});

test("applySyncedSettings: engine custom with no custom engine keeps the previous engine", () => {
  const before = e.settings.engine;
  ag({ type: "applySyncedSettings", settings: { engine: "custom" } });
  expect(e.settings.engine).toBe(before);
});

test("applySyncedSettings: unchanged settings leave the state as is, once their first arrival is noted", () => {
  ag({ type: "applySyncedSettings", settings: { vimMode: e.settings.vimMode } });
  expect(e.syncedSettingsArrived).toBe(true);
  const s = e;
  ag({ type: "applySyncedSettings", settings: { vimMode: e.settings.vimMode } });
  expect(e).toBe(s);
});

describe("applySyncedSpaces", () => {
  const space = (id: string, extra: Partial<BrowserState["spaces"][number]> = {}) => ({ ...initialState(genId).spaces[0]!, id, ...extra });
  const fav = (id: string) => ({ id, url: `https://${id}.test/`, title: id, favicon: null });
  const spaceOf = (id: string) => e.spaces.find((s) => s.id === id)!;

  test("replaces both lists and leaves the open tabs alone", () => {
    const t = open("https://a.test/");
    ag({ type: "applySyncedSpaces", spaces: [space(P, { name: "Renamed" }), space("S2")], essentials: [fav("E1")] });
    expect(e.spaces.map((s) => s.id)).toEqual([P, "S2"]);
    expect(spaceOf(P).name).toBe("Renamed");
    expect(e.essentials.map((x) => x.id)).toEqual(["E1"]);
    expect(e.tabs[t]).toBeDefined();
  });

  test("merged spaces are kept for the host, chained onto the latest id, never onto themselves", () => {
    ag({ type: "createSpace", name: "B", icon: "x", private: false, profile: "default", windowId: F });
    const B = e.spaces[1]!.id;
    ag({ type: "applySyncedSpaces", spaces: [space(P), space("S2")], essentials: [], remap: { [B]: "S2", [P]: P, F9: "F8" } });
    expect(e.spaceRemap).toEqual({ [B]: "S2" }); // a favorite's or a self entry is not a space move
    ag({ type: "applySyncedSpaces", spaces: [space("S3")], essentials: [], remap: { S2: "S3" } });
    expect(e.spaceRemap).toEqual({ [B]: "S3", S2: "S3" });
  });

  test("a merged space's id that comes back as a live space leaves the moves (its data is no longer drained)", () => {
    ag({ type: "createSpace", name: "B", icon: "x", private: false, profile: "default", windowId: F });
    const B = e.spaces[1]!.id;
    ag({ type: "applySyncedSpaces", spaces: [space(P), space("S2")], essentials: [], remap: { [B]: "S2" } });
    ag({ type: "applySyncedSpaces", spaces: [space(P), space("S2"), space(B)], essentials: [] });
    expect(e.spaceRemap).toEqual({});
  });

  test("a tab in a space no longer listed moves to the first space instead of closing", () => {
    ag({ type: "createSpace", name: "B", icon: "x", private: false, profile: "default", windowId: F });
    const B = e.spaces[1]!.id;
    const t = open("https://a.test/", { spaceId: B });
    ag({ type: "applySyncedSpaces", spaces: [space("S2"), space(P)], essentials: [] });
    expect(e.tabs[t]!.spaceId).toBe("S2");
    expect(fen().order[B]).toBeUndefined();
    expect(order("S2")).toContain(t);
  });

  test("a window showing a removed space shows the first space", () => {
    ag({ type: "applySyncedSpaces", spaces: [space("S2")], essentials: [] });
    expect(fen().activeSpace).toBe("S2");
  });

  test("a tab linked to a favorite no longer listed keeps its page, unlinked", () => {
    ag({ type: "applySyncedSpaces", spaces: [space(P, { pinned: [fav("F1")] })], essentials: [fav("E1")] });
    const t = open("https://p.test/");
    const u = open("https://e.test/");
    e.tabs[t]!.link = { type: "pinned", id: "F1" };
    e.tabs[u]!.link = { type: "essential", id: "E1" };
    ag({ type: "applySyncedSpaces", spaces: [space(P)], essentials: [] });
    expect(e.tabs[t]!.link).toBeNull();
    expect(e.tabs[u]!.link).toBeNull();
    expect(e.tabs[t]!.url).toBe("https://p.test/");
    expect(order()).toContain(t);
    expect(order()).toContain(u);
  });

  test("remap rewrites tab spaces, links and windows' active space", () => {
    const t = open("https://a.test/");
    ag({ type: "applySyncedSpaces", spaces: [space("S2"), space("S3")], essentials: [], remap: { [P]: "S3" } });
    expect(e.tabs[t]!.spaceId).toBe("S3");
    expect(fen().activeSpace).toBe("S3");
    expect(order("S3")).toContain(t);
  });

  test("remap carries a favorite link to the favorite's new id", () => {
    ag({ type: "applySyncedSpaces", spaces: [space(P, { pinned: [fav("F1")] })], essentials: [] });
    const t = open("https://p.test/");
    e.tabs[t]!.link = { type: "pinned", id: "F1" };
    ag({ type: "applySyncedSpaces", spaces: [space(P, { pinned: [fav("F2")] })], essentials: [], remap: { F1: "F2" } });
    expect(e.tabs[t]!.link).toEqual({ type: "pinned", id: "F2" });
  });

  test("no space listed leaves one fresh default space", () => {
    const t = open("https://a.test/");
    ag({ type: "applySyncedSpaces", spaces: [], essentials: [] });
    expect(e.spaces).toHaveLength(1);
    expect(e.spaces[0]!.id).not.toBe(P);
    expect(e.spaces[0]!.name).toBe(initialState(genId).spaces[0]!.name);
    expect(e.tabs[t]!.spaceId).toBe(e.spaces[0]!.id);
    expect(fen().activeSpace).toBe(e.spaces[0]!.id);
  });

  test("only a private space listed adds a fresh public one, where dropped tabs go", () => {
    const t = open("https://a.test/");
    ag({ type: "applySyncedSpaces", spaces: [space("PRIV", { private: true })], essentials: [] });
    expect(e.spaces.map((s) => s.private)).toEqual([true, false]);
    const pub = e.spaces[1]!.id;
    expect(e.tabs[t]!.spaceId).toBe(pub);
    expect(fen().activeSpace).toBe(pub);
  });

  test("spaces folded into the first keep the first one's active tab", () => {
    ag({ type: "createSpace", name: "B", icon: "x", private: false, profile: "default", windowId: F });
    const B = e.spaces[1]!.id;
    const a = open("https://a.test/", { spaceId: P });
    const b = open("https://b.test/", { spaceId: B });
    fen().active[P] = a;
    fen().active[B] = b;
    ag({ type: "applySyncedSpaces", spaces: [space(P)], essentials: [] });
    expect(active(P)).toBe(a);
  });

  test("a tab linked to a pin moved to another space follows it", () => {
    ag({ type: "applySyncedSpaces", spaces: [space(P, { pinned: [fav("F1")] }), space("S2")], essentials: [] });
    const t = open("https://p.test/");
    e.tabs[t]!.link = { type: "pinned", id: "F1" };
    ag({ type: "applySyncedSpaces", spaces: [space(P), space("S2", { pinned: [fav("F1")] })], essentials: [] });
    expect(e.tabs[t]!.spaceId).toBe("S2");
    expect(e.tabs[t]!.link).toEqual({ type: "pinned", id: "F1" });
    expect(order()).not.toContain(t);
    expect(order("S2")).not.toContain(t);
  });

  test("the schema rejects a bad site or an oversized icon", () => {
    const bad = (x: object) => SchemaAction.safeParse({ type: "applySyncedSpaces", spaces: [space(P)], essentials: [{ ...fav("E"), ...x }] }).success;
    expect(bad({ site: "Bad Site!" })).toBe(false);
    expect(bad({ favicon: "x".repeat(FAVICON_MAX + 1) })).toBe(false);
    expect(bad({ site: "ok-site" })).toBe(true);
  });

  test("never drops a login profile", () => {
    ag({ type: "applySyncedSpaces", spaces: [space(P, { profile: "work" })], essentials: [] });
    expect(profilesInUse(e)).toContain("default");
    expect(profilesInUse(e)).toContain("work");
    ag({ type: "applySyncedSpaces", spaces: [space(P)], essentials: [] });
    expect(e.profiles.map((p) => p.id)).toEqual(expect.arrayContaining(["default", "work"]));
  });

  test("the action schema accepts it", () => {
    expect(SchemaAction.safeParse({ type: "applySyncedSpaces", spaces: [space(P)], essentials: [fav("E")], remap: { a: "b" } }).success).toBe(true);
    expect(SchemaAction.safeParse({ type: "applySyncedSpaces", spaces: [{ id: 1 }], essentials: [] }).success).toBe(false);
  });
});

test("setSyncLinked and setSyncSpacesChoice set their fields", () => {
  ag({ type: "setSyncLinked", vaultId: "v1" });
  expect(e.syncLinked).toBe("v1");
  ag({ type: "setSyncLinked", vaultId: null });
  expect(e.syncLinked).toBeNull();
  ag({ type: "setSyncSpacesChoice", choice: { spaces: 2, essentials: 1 } });
  expect(e.syncSpacesChoice).toEqual({ spaces: 2, essentials: 1 });
  ag({ type: "setSyncSpacesChoice", choice: null });
  expect(e.syncSpacesChoice).toBeNull();
});
