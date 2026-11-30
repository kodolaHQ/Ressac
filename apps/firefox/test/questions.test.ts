import { expect, it } from "vitest";
import { initialState } from "../core/state/initial-state";
import { Questions } from "../chrome/agent/questions";
import { createStore } from "../chrome/store/store";

it("a question already stale when asked (tab gone) is refused at once, without a card", async () => {
  const store = createStore(initialState());
  const questions = new Questions(store);
  const win = store.state.windows[0]!.id;
  const answer = questions.ask({ id: "gone", title: "A", url: "https://a.test/", space: "" }, win);
  expect(questions.pending()).toEqual([]);
  expect(await answer).toBe(false);
});

it("a question of a closed window moves to the other, or is refused without one", async () => {
  const store = createStore(initialState());
  const questions = new Questions(store);
  const a = store.state.windows[0]!.id;
  store.dispatch({ type: "openWindow", id: "b" });
  store.dispatch({ type: "openTab", windowId: a, url: "https://a.test/", activate: true }, () => "t");
  store.dispatch({ type: "openTab", windowId: "b", url: "https://b.test/", activate: true }, () => "u");
  const answer = questions.ask({ id: "t", title: "A", url: "https://a.test/", space: "" }, a);
  expect(questions.pending()).toMatchObject([{ windowId: a, tabId: "t" }]);
  questions.windowClosed(a, "b");
  expect(questions.pending()).toMatchObject([{ windowId: "b", tabId: "u" }]);
  questions.windowClosed("b", undefined);
  expect(questions.pending()).toEqual([]);
  expect(await answer).toBe(false);
});

it("an address card carries the masked danger line, and omits it when absent", () => {
  const store = createStore(initialState());
  const questions = new Questions(store);
  const win = store.state.windows[0]!.id;
  void questions.askAddress({ url: "https://a.test/?q=x", reason: "r", agent: "A", danger: "Contient un IBAN : FR76••••0189" }, win);
  void questions.askAddress({ url: "https://b.test/", reason: "r", agent: "A" }, win);
  const [a, b] = questions.pending();
  expect(a).toMatchObject({ permissions: ["agent-address"], danger: "Contient un IBAN : FR76••••0189" });
  expect(b).not.toHaveProperty("danger");
});

it("a site's question waits without a delay; it falls (`withdrawn`) on its signal or when its tab closes", async () => {
  const store = createStore(initialState());
  const questions = new Questions(store);
  const win = store.state.windows[0]!.id;
  store.dispatch({ type: "openTab", windowId: win, url: "https://a.test/", activate: true }, () => "t");
  const site = { tabId: "t", windowId: win, origin: "https://a.test", permissions: ["notifications" as const] };
  let answer = questions.askSite(site);
  // A site question: on its tab only (no fenetreId), shown as a banner.
  expect(questions.pending()).toEqual([{ id: expect.any(String), tabId: "t", origin: "https://a.test", permissions: ["notifications"] }]);
  questions.answer(questions.pending()[0]!.id, "allow");
  expect(await answer).toBe("allow");

  const ac = new AbortController();
  answer = questions.askSite(site, ac.signal);
  ac.abort();
  expect(await answer).toBe("withdrawn");
  expect(questions.pending()).toEqual([]);

  answer = questions.askSite(site);
  store.dispatch({ type: "closeTab", id: "t" });
  expect(await answer).toBe("withdrawn");
  expect(await questions.askSite(site)).toBe("withdrawn");
  expect(questions.pending()).toEqual([]);
});

it("the dev tools card answers the ticked rights, [] on a refusal, on its signal or when its tab goes to another site", async () => {
  const store = createStore(initialState());
  const questions = new Questions(store);
  const win = store.state.windows[0]!.id;
  store.dispatch({ type: "openTab", windowId: win, url: "https://a.test/", activate: true }, () => "t");
  const o = { id: "t", title: "A", url: "https://a.test/", space: "" };
  const d = { rights: ["console" as const, "network" as const], reason: "Pourquoi.", agent: "Claude Code" };
  let answer = questions.askDevTools(o, d, win);
  expect(questions.pending()).toMatchObject([{ target: "t", origin: "https://a.test", permissions: ["devtools"], ...d }]);
  questions.answer(questions.pending()[0]!.id, "allow", undefined, ["console"]);
  expect(await answer).toEqual(["console"]);

  answer = questions.askDevTools(o, d, win);
  questions.answer(questions.pending()[0]!.id, "deny", undefined, ["console"]);
  expect(await answer).toEqual([]);

  const ac = new AbortController();
  answer = questions.askDevTools(o, d, win, ac.signal);
  ac.abort();
  expect(await answer).toEqual([]);

  answer = questions.askDevTools(o, d, win);
  store.dispatch({ type: "updateTab", id: "t", fields: { url: "https://b.test/" } });
  expect(await answer).toEqual([]);
  expect(questions.pending()).toEqual([]);
});

it("the widget data card: the origin per kind; Autoriser answers true; a site app's dev tools card falls when its window closes", async () => {
  const store = createStore(initialState());
  let open = [{ id: "vidola", url: "https://vidola.test/" }];
  const questions = new Questions(store, () => open);
  const win = store.state.windows[0]!.id;
  const kinds = [
    questions.askWidgetData({ id: "meteo", name: "Météo", agent: "Claude" }, win),
    questions.askWidgetData({ id: "envoi", name: "Envoi", agent: "Claude", kind: "action" }, win),
    questions.askWidgetData({ id: "vidola", name: "Vidola", agent: "Claude", kind: "site" }, win),
  ];
  expect(questions.pending()).toMatchObject([
    { origin: "ressac-widget://meteo", permissions: ["widget-data"], title: "Météo", widget: "meteo", agent: "Claude", windowId: win },
    { origin: "ressac://action/envoi", action: "envoi" },
    { origin: "ressac-site://vidola", site: "vidola" },
  ]);
  for (const q of questions.pending()) questions.answer(q.id, "allow");
  expect(await Promise.all(kinds)).toEqual([true, true, true]);

  const rights = questions.askDevTools({ id: "site:vidola", title: "Vidola", url: "https://vidola.test/", space: "" }, { rights: ["console"], reason: "r", agent: "Claude" }, win);
  expect(questions.pending()).toHaveLength(1);
  open = [];
  questions.dropStale();
  expect(questions.pending()).toEqual([]);
  expect(await rights).toEqual([]);
});

it("the widget data card: « Toujours pour ce widget » answers always for a widget only, a refusal stays false", async () => {
  const store = createStore(initialState());
  const questions = new Questions(store, () => []);
  const win = store.state.windows[0]!.id;
  const asks = [
    questions.askWidgetData({ id: "meteo", name: "Météo", agent: "Claude" }, win),
    questions.askWidgetData({ id: "envoi", name: "Envoi", agent: "Claude", kind: "action" }, win),
    questions.askWidgetData({ id: "plage", name: "Plage", agent: "Claude" }, win),
  ];
  const [meteo, envoi, plage] = questions.pending();
  questions.answer(meteo!.id, "allow", { always: true });
  // An action's card has no lasting answer: it counts for the conversation.
  questions.answer(envoi!.id, "allow", { always: true });
  questions.answer(plage!.id, "deny", { always: true });
  expect(await Promise.all(asks)).toEqual(["always", true, false]);
});

it("a card on an agent app window falls when the window closes or goes to another origin (a relaunch on another port)", async () => {
  const store = createStore(initialState());
  let open = [{ folder: "essai", url: "http://localhost:15280/" }];
  const questions = new Questions(store, () => [], () => open);
  const win = store.state.windows[0]!.id;
  const ask = () => questions.ask({ id: "app:essai", title: "Essai", url: "http://localhost:15280/", space: "" }, win);
  const first = ask();
  expect(questions.pending()).toHaveLength(1);
  open = [{ folder: "essai", url: "http://localhost:15281/" }];
  questions.dropStale();
  expect(questions.pending()).toEqual([]);
  expect(await first).toBe(false);
  open = [{ folder: "essai", url: "http://localhost:15280/" }];
  const second = ask();
  expect(questions.pending()).toHaveLength(1);
  open = [];
  questions.dropStale();
  expect(questions.pending()).toEqual([]);
  expect(await second).toBe(false);
});

it("the read card offers « Toujours pour cet onglet » only when asked to, and answers always only then", async () => {
  const store = createStore(initialState());
  const questions = new Questions(store);
  const win = store.state.windows[0]!.id;
  store.dispatch({ type: "openTab", windowId: win, url: "https://a.test/", activate: true }, () => "t");
  const tab = { id: "t", title: "A", url: "https://a.test/", space: "" };
  const offered = questions.ask(tab, win, undefined, true);
  const plain = questions.ask(tab, win);
  const [a, b] = questions.pending();
  expect(a).toMatchObject({ permissions: ["read-tab"], always: true });
  expect(b).not.toHaveProperty("always");
  questions.answer(a!.id, "allow", { always: true });
  // A forged « always » on a card that did not offer it is a plain yes.
  questions.answer(b!.id, "allow", { always: true });
  expect(await Promise.all([offered, plain])).toEqual(["always", true]);
  const once = questions.ask(tab, win, undefined, true);
  questions.answer(questions.pending()[0]!.id, "allow");
  const refused = questions.ask(tab, win, undefined, true);
  questions.answer(questions.pending()[0]!.id, "deny", { always: true });
  expect(await Promise.all([once, refused])).toEqual([true, false]);
});
