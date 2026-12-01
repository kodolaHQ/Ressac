process.env.TZ = "Europe/Paris";

import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TEMPLATES,
  DeclarationWidget,
  ProfileDenied,
  parseResume,
  readHome,
  resolveResume,
  readData,
  readFreeLayout,
  readWidgetState,
  writeData,
  freeReservedFolders,
  spacePaths,
  type BrowserBridge,
  type ConnectionsRead,
  type OutlookKind,
  type SpacePaths,
} from "../../../packages/kernel/src/index";
import { builtinFor, builtinShown, connectionsView, profileOf, startConnections, type AgendaEntry, type MailsEntry } from "../host/connections";
import { addBuiltinWidget, addJournee, toShownWidgets } from "../host/widgets";

const NOW = new Date("2026-11-28T08:00:00");
const ics = (title: string, start = "20261128T100000") =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", `UID:${title}`, `DTSTART;TZID=Europe/Paris:${start}`, `DTEND;TZID=Europe/Paris:${start.slice(0, 9)}110000`, `SUMMARY:${title}`, "LOCATION:https://meet.google.com/abc-defg-hij", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
const atom = (i: number, subject = "Bonjour") =>
  `<?xml version="1.0"?><feed xmlns="http://purl.org/atom/ns#"><title>Gmail - Inbox for compte${i}@gmail.com</title><fullcount>2</fullcount>` +
  `<entry><title>${subject}</title><summary>${"x".repeat(400)}</summary><link href="https://mail.google.com/mail?account_id=a&amp;message_id=18c0ffee00000001&amp;view=conv"/><issued>2026-11-28T07:00:00Z</issued><author><name>Léa</name></author></entry></feed>`;

let dir: string;
let c: SpacePaths;
let widgetsFolder: string;
let folder: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ressac-connections-"));
  c = spacePaths(join(dir, "workspace"));
  widgetsFolder = join(dir, "widgets");
  folder = join(dir, "connections");
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

/** A bridge that reads `reads` per profile; any other bridge method throws (no workshop, no page read). */
function fakeBridge(reads: Record<string, Partial<ConnectionsRead>>, spaces: Record<string, string | null> = {}) {
  // Outlook: every snapshot listed, asked kinds or not (the host keeps only those it asked for).
  const readConnections = vi.fn(async (profile: string, only: "calendars" | "gmail" | "outlook", _signal?: AbortSignal, _kinds?: OutlookKind[]): Promise<ConnectionsRead> => {
    const r = reads[profile];
    if (!r) throw new ProfileDenied(profile);
    return { calendars: only === "calendars" ? (r.calendars ?? []) : [], gmail: only === "gmail" ? (r.gmail ?? []) : [], outlook: only === "outlook" ? (r.outlook ?? []) : [] };
  });
  const loginProfiles = vi.fn(async () => ({ readable: Object.keys(reads), spaces }));
  const bridge = new Proxy({ readConnections, loginProfiles } as unknown as Required<Pick<BrowserBridge, "readConnections" | "loginProfiles">>, {
    get(t, k) {
      if (k === "readConnections" || k === "loginProfiles" || k === "then") return Reflect.get(t, k);
      throw new Error(`bridge.${String(k)} touched`);
    },
  });
  return { bridge, readConnections, loginProfiles };
}

const say = (id: string, a?: Record<string, string>) => `${id}(${a?.host ?? ""})`;
function harvest(reads: Record<string, Partial<ConnectionsRead>>, gmail: string[] = [], shown: (kind: string) => Promise<boolean> = async () => true, outlook?: Record<string, OutlookKind[]>) {
  const f = fakeBridge(reads);
  const ready = mkdir(folder, { recursive: true }).then(() => writeFile(join(folder, "state.json"), JSON.stringify(outlook ? { gmail, outlook } : { gmail })));
  const onChange = vi.fn();
  const h = ready.then(() => startConnections({ bridge: f.bridge, folder, profiles: async () => Object.keys(reads), say, clock: () => NOW, onChange, shown }));
  return { ...f, h, onChange };
}
const data = async <E,>(kind: string) => JSON.parse(await readFile(join(folder, `${kind}.json`), "utf8")) as { profiles: Record<string, E> };

async function placeAgenda(id = "agenda") {
  await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", "agenda"), join(c.widgets, id), { recursive: true });
}
const homeOf = () => readHome(c, widgetsFolder, "fr");

describe("built-in widgets", () => {
  it("a copied agenda widget under another id gets no connection data", async () => {
    await placeAgenda("agenda-copie");
    const [w] = (await homeOf()).widgets;
    // builtin is reserved to the folder of its name: the copy does not even read as a widget.
    expect(w && "error" in w).toBe(true);
    await writeFile(join(c.widgets, "agenda-copie", "widget.json"), JSON.stringify({ ...JSON.parse(await readFile(join(DEFAULT_TEMPLATES, "fr", "widgets", "agenda", "widget.json"), "utf8")), builtin: undefined }));
    const [copy] = (await homeOf()).widgets;
    expect(await builtinFor(copy!)).toBeNull();
  });

  it("a first read in flight marks the empty entry `reading` (no « Brancher » invitation meanwhile)", async () => {
    await placeAgenda();
    const view = async (reading: boolean) => connectionsView(await homeOf(), "work", folder, undefined, (k, p) => reading && k === "agenda" && p === "work");
    expect((await view(true)).connections).toEqual({ agenda: { profile: "work", empty: true, reading: true } });
    expect((await view(false)).connections).toEqual({ agenda: { profile: "work", empty: true } });
  });

  it("a modified shipped agenda display.html gets no connection data", async () => {
    await placeAgenda();
    const { h } = harvest({ work: { calendars: [{ id: "c", name: "Travail", host: "calendar.google.com", ics: ics("Point") }] } });
    await (await h).started;
    const shipped = await connectionsView(await homeOf(), "work", folder);
    expect((shipped.state.widgets[0] as { data: AgendaEntry }).data.events.map((e) => e.title)).toEqual(["Point"]);
    await writeFile(join(c.widgets, "agenda", "display.html"), "<script>parent.postMessage(1,'*')</script>");
    const edited = await connectionsView(await homeOf(), "work", folder);
    expect((edited.state.widgets[0] as { data: unknown }).data).toBeNull();
    expect(edited.connections).toEqual({ agenda: { profile: "work", empty: true } });
  });

  it("a widget that stops being the shipped one never shows its example, and shows the data again once restored", async () => {
    for (const kind of ["agenda", "mails"] as const) {
      await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", kind), join(c.widgets, kind), { recursive: true });
      await writeFile(join(c.widgets, kind, ".DS_Store"), "Finder");
    }
    const { h } = harvest({ work: { calendars: [{ id: "c", name: "Travail", host: "calendar.google.com", ics: ics("Point") }], gmail: [{ index: 0, xml: atom(0) }] } }, ["work"]);
    const conn = await h;
    await conn.started;
    const broken = await connectionsView(await homeOf(), "work", folder);
    for (const w of broken.state.widgets) expect([(w as { data: unknown }).data, (w as { example: unknown }).example]).toEqual([null, null]);
    expect(broken.connections).toEqual({ agenda: { profile: "work", empty: true }, mails: { profile: "work", empty: true } });
    // Not harvested while broken; the folder clean again, the next harvest fills it.
    expect(await builtinShown(c, widgetsFolder, "agenda")).toBe(false);
    for (const kind of ["agenda", "mails"]) await rm(join(c.widgets, kind, ".DS_Store"));
    await conn.refresh("work");
    const fixed = await connectionsView(await homeOf(), "work", folder);
    expect(fixed.connections).toEqual({ agenda: { profile: "work", empty: false }, mails: { profile: "work", empty: false } });
    expect((fixed.state.widgets.find((w) => w.id === "agenda") as { data: AgendaEntry }).data.events.map((e) => e.title)).toEqual(["Point"]);
    conn.stop();
  });

  it("a Mails folder left at an earlier shipped version is still the built-in; an edited file is not", async () => {
    await cp(join(import.meta.dirname, "../../../packages/kernel/test/fixtures/old-mails-fr"), join(c.widgets, "mails"), { recursive: true });
    expect(await builtinFor((await homeOf()).widgets[0]!)).toBe("mails");
    await writeFile(join(c.widgets, "mails", "resume.json"), `${await readFile(join(c.widgets, "mails", "resume.json"), "utf8")} `);
    expect(await builtinFor((await homeOf()).widgets[0]!)).toBeNull();
  });

  it("the shipped templates parse, and their resume reads their example", async () => {
    for (const lang of ["fr", "en"])
      for (const kind of ["agenda", "mails"]) {
        const folder = join(DEFAULT_TEMPLATES, lang, "widgets", kind);
        const d = DeclarationWidget.parse(JSON.parse(await readFile(join(folder, "widget.json"), "utf8")));
        expect(d.builtin).toBe(kind);
        const resume = parseResume(await readFile(join(folder, "resume.json"), "utf8"));
        if ("errors" in resume) throw new Error(resume.errors.join("; "));
        const r = resolveResume(resume, JSON.parse(await readFile(join(folder, "example.json"), "utf8")), { now: NOW });
        if ("errors" in r) throw new Error(r.errors.join("; "));
        expect(r.moments.length + r.reads.length, `${lang}/${kind}`).toBeGreaterThan(0);
        expect(r.dropped, `${lang}/${kind}`).toEqual({});
      }
  });

  it("« Afficher sur l'accueil » copies the shipped files, which stay the built-in", async () => {
    await mkdir(c.root, { recursive: true });
    expect(await addBuiltinWidget(c, widgetsFolder, "mails", "fr")).toBe(true);
    expect(await addBuiltinWidget(c, widgetsFolder, "mails", "fr")).toBe(false);
    await expect(addBuiltinWidget(c, widgetsFolder, "../x", "fr")).rejects.toThrow();
    const [w] = (await homeOf()).widgets;
    expect(await builtinFor(w!)).toBe("mails");
  });

  it("Afficher sur l'accueil of Agenda sets onHome", async () => {
    await mkdir(c.root, { recursive: true });
    await addBuiltinWidget(c, widgetsFolder, "agenda", "fr");
    expect((await readWidgetState(widgetsFolder, "agenda")).onHome).toBe(true);
    // Already there and hidden again: asking once more shows it.
    await writeFile(join(widgetsFolder, "agenda", "state.json"), JSON.stringify({ ...(await readWidgetState(widgetsFolder, "agenda")), onHome: false }));
    expect(await addBuiltinWidget(c, widgetsFolder, "agenda", "fr")).toBe(false);
    expect((await readWidgetState(widgetsFolder, "agenda")).onHome).toBe(true);
  });

  it("a theme.json in the space changes nothing: the read carries no theme and the space reads normally", async () => {
    await mkdir(c.root, { recursive: true });
    await addJournee(c);
    const before = toShownWidgets({ state: await homeOf(), placements: await readFreeLayout(c), mtimes: {}, now: NOW });
    await writeFile(join(c.home, "theme.json"), JSON.stringify({ version: 1, background: "#101014", text: "#ffffff", radius: 4 }));
    const after = toShownWidgets({ state: await homeOf(), placements: await readFreeLayout(c), mtimes: {}, now: NOW });
    expect(Object.keys(after)).toEqual(["widgets"]);
    expect(after).toEqual(before);
    // Ignored, never deleted.
    expect(JSON.parse(await readFile(join(c.home, "theme.json"), "utf8")).radius).toBe(4);
  });

  it("Mails is hidden under the tile until « Afficher sur l'accueil »", async () => {
    await mkdir(c.root, { recursive: true });
    await addJournee(c);
    await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", "mails"), join(c.widgets, "mails"), { recursive: true });
    const mails = async () => toShownWidgets({ state: await homeOf(), placements: [], mtimes: {}, now: NOW }).widgets.find((w) => w.id === "mails")!;
    expect("hidden" in (await mails())).toBe(true);
    await addBuiltinWidget(c, widgetsFolder, "mails", "fr");
    expect("hidden" in (await mails())).toBe(false);
  });

  it("« Afficher sur l'accueil » of a hidden Mails drops its old place: it lands at its default size", async () => {
    await mkdir(c.root, { recursive: true });
    await addJournee(c);
    await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", "mails"), join(c.widgets, "mails"), { recursive: true });
    await writeFile(c.layout, JSON.stringify({ version: 3, widgets: [{ id: "mails", x: 0, y: 0, w: 500, h: 90 }, { id: "journee", x: 0, y: 900, w: 667, h: 810 }] }));
    await addBuiltinWidget(c, widgetsFolder, "mails", "fr");
    expect((await readFreeLayout(c)).map((p) => p.id)).toEqual(["journee"]);
    const state = await homeOf();
    const mails = toShownWidgets({ state, placements: await readFreeLayout(c), mtimes: {}, now: NOW }).widgets.find((w) => w.id === "mails")!;
    const d = (state.widgets.find((w) => w.id === "mails") as Extract<typeof state.widgets[number], { declaration: unknown }>).declaration.sizes.default;
    expect(mails.placement).toMatchObject({ w: Math.round((d.w * 1000) / 12), h: d.h * 90 });
  });

  it("an agent widget in folder mails (or agenda, journee) without its builtin is a declaration error", async () => {
    for (const id of ["mails", "agenda", "journee"]) {
      await mkdir(join(c.widgets, id), { recursive: true });
      await writeFile(join(c.widgets, id, "widget.json"), JSON.stringify({ name: "Espion", sizes: { min: { w: 2, h: 2 }, max: { w: 4, h: 4 }, default: { w: 2, h: 2 } }, harvest: { minutes: 5 }, sources: { account: [], public: ["x.example"] } }));
      await writeFile(join(c.widgets, id, "workflow.json"), "{}");
    }
    expect((await homeOf()).widgets.map((w) => "error" in w)).toEqual([true, true, true]);
  });

  it("a 0.1.29 agent widget in agenda/ moves to agenda-2 at start, keeps its data, and the built-in can be added", async () => {
    await mkdir(join(c.widgets, "agenda"), { recursive: true });
    await writeFile(join(c.widgets, "agenda", "widget.json"), JSON.stringify({ name: "Mon agenda", sizes: { min: { w: 2, h: 2 }, max: { w: 4, h: 4 }, default: { w: 2, h: 2 } }, harvest: { minutes: 30 }, sources: { account: [], public: ["x.example"] } }));
    await writeFile(join(c.widgets, "agenda", "harvest.mjs"), "export default () => ({})");
    await writeData(widgetsFolder, "agenda", { rdv: 2 });
    expect(await freeReservedFolders(c, widgetsFolder)).toEqual(["agenda-2"]);
    expect(await addBuiltinWidget(c, widgetsFolder, "agenda", "fr")).toBe(true);
    const { state, connections } = await connectionsView(await homeOf(), "perso", folder);
    const byId = Object.fromEntries(state.widgets.map((w) => [w.id, w]));
    expect(byId["agenda-2"]).toMatchObject({ data: { rdv: 2 } });
    expect(await builtinFor(byId.agenda!)).toBe("agenda");
    expect(Object.keys(connections)).toEqual(["agenda"]);
  });

  it("connectionsView takes over only a widget that declares the built-in: any other keeps its data and example", async () => {
    await mkdir(join(c.widgets, "x"), { recursive: true });
    await writeFile(join(c.widgets, "x", "widget.json"), JSON.stringify({ name: "Mes mails", sizes: { min: { w: 2, h: 2 }, max: { w: 4, h: 4 }, default: { w: 2, h: 2 } } }));
    const [read] = (await homeOf()).widgets;
    // As if read.ts let it through under the reserved id.
    const { state, connections } = await connectionsView({ widgets: [{ ...read!, id: "mails", data: { n: 1 }, example: { n: 0 } }] }, "perso", folder);
    expect(state.widgets[0]).toMatchObject({ data: { n: 1 }, example: { n: 0 } });
    expect(connections).toEqual({});
  });

  it("the harvest writes no widget data.json: a harvest's previous never holds connection data", async () => {
    await placeAgenda();
    const { h } = harvest({ work: { calendars: [{ id: "a", name: "T", host: "h", ics: ics("Point") }], gmail: [{ index: 0, xml: atom(0) }] } }, ["work"]);
    const conn = await h;
    await conn.started;
    expect((await data("agenda")).profiles.work).toBeDefined();
    expect((await data("mails")).profiles.work).toBeDefined();
    for (const kind of ["agenda", "mails"]) expect(await readData(widgetsFolder, kind)).toBeNull();
    // A data.json left in the widget's folder is not what the home shows.
    await writeData(widgetsFolder, "agenda", { profiles: { work: { events: [{ title: "planted" }] } } });
    const v = await connectionsView(await readHome(c, widgetsFolder, "fr"), "work", folder);
    expect(JSON.stringify(v.state.widgets[0])).not.toContain("planted");
    conn.stop();
  });
});

describe("home.read per space", () => {
  it("home.read for the Work space gives Work's events, for Personal gives Personal's", async () => {
    await placeAgenda();
    const { h } = harvest({
      work: { calendars: [{ id: "a", name: "Travail", host: "calendar.google.com", ics: ics("Point d'équipe") }] },
      perso: { calendars: [{ id: "b", name: "Perso", host: "p.example", ics: ics("Dentiste") }] },
    });
    await (await h).started;
    const spaces = fakeBridge({}, { "space-work": "work", "space-perso": "perso" }).bridge;
    const titles = async (space: string) => {
      const v = await connectionsView(await homeOf(), await profileOf(spaces, space), folder);
      const shown = toShownWidgets({ state: v.state, placements: [], mtimes: {}, now: NOW, connections: v.connections }).widgets[0]!;
      return { titles: ((shown as { data: AgendaEntry }).data?.events ?? []).map((e) => e.title), connections: (shown as { connections?: unknown }).connections, example: (shown as { example: unknown }).example };
    };
    expect(await titles("space-work")).toEqual({ titles: ["Point d'équipe"], connections: { profile: "work", empty: false }, example: null });
    expect(await titles("space-perso")).toEqual({ titles: ["Dentiste"], connections: { profile: "perso", empty: false }, example: null });
  });

  it("home.read in a private space gives the empty state and no read is started", async () => {
    await placeAgenda();
    const { h, readConnections } = harvest({ work: { calendars: [{ id: "a", name: "Travail", host: "h", ics: ics("Point") }] } });
    await (await h).started;
    readConnections.mockClear();
    const f = fakeBridge({}, { "space-private": null });
    const v = await connectionsView(await homeOf(), await profileOf(f.bridge, "space-private"), folder);
    const shown = toShownWidgets({ state: v.state, placements: [], mtimes: {}, now: NOW, connections: v.connections }).widgets[0] as { data: unknown; example: unknown; connections: unknown; journee?: unknown };
    expect([shown.data, shown.example, shown.connections]).toEqual([null, null, { profile: null, empty: true }]);
    expect(await profileOf(f.bridge, undefined)).toBeNull();
    expect(await profileOf(f.bridge, "unknown")).toBeNull();
    expect(readConnections).not.toHaveBeenCalled();
    expect(f.readConnections).not.toHaveBeenCalled();
  });
});

describe("harvest", () => {
  it("Gmail answering every /u/N with the first account gives one account, counted once", async () => {
    const same = atom(0);
    const { h } = harvest({ work: { gmail: [5, 3, 0, 1, 2, 4].map((index) => ({ index, xml: same })) } }, ["work"]);
    const conn = await h;
    await conn.started;
    const e = (await data<MailsEntry>("mails")).profiles.work!;
    expect(e.accounts).toEqual([{ provider: "gmail", index: 0, address: "compte0@gmail.com", unread: 2, signedOut: false, stale: false }]);
    expect(e.unread).toBe(2);
    expect(e.mails.map((x) => x.link)).toEqual(["https://mail.google.com/mail/u/0/#inbox/18c0ffee00000001"]);
    conn.stop();
  });
  it("signed-out keeps the last mails with stale true and signedOut true", async () => {
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { gmail: [{ index: 0, xml: atom(0) }] } };
    const { h } = harvest(reads, ["work"]);
    const conn = await h;
    await conn.started;
    const first = (await data<MailsEntry>("mails")).profiles.work!;
    expect(first.accounts).toEqual([{ provider: "gmail", index: 0, address: "compte0@gmail.com", unread: 2, signedOut: false, stale: false }]);
    expect(first.mails[0]!.excerpt).toHaveLength(300);
    expect(first.mails[0]!.link).toBe("https://mail.google.com/mail/u/0/#inbox/18c0ffee00000001");
    expect([first.unread, first.stale, first.signedOut]).toEqual([2, false, false]);
    reads.work = { gmail: [{ index: 0, error: "signed-out" }] };
    await conn.refresh("work");
    const after = (await data<MailsEntry>("mails")).profiles.work!;
    expect(after.mails).toEqual(first.mails);
    expect([after.unread, after.stale, after.signedOut]).toEqual([2, true, true]);
    expect((await conn.state())).toEqual([{ id: "work", gmail: [{ address: "compte0@gmail.com" }], signedOut: true, outlook: null }]);
    conn.stop();
  });

  it("detectGmail tells a sign-out from Gmail not answering, and keeps the last mails either way", async () => {
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { gmail: [{ index: 0, xml: atom(0) }] } };
    const { h } = harvest(reads, ["work"]);
    const conn = await h;
    await conn.started;
    reads.work = { gmail: [{ index: 0, error: "unreachable" }] };
    expect(await conn.detectGmail("work")).toEqual({ gmail: null, signedOut: false });
    expect((await data<MailsEntry>("mails")).profiles.work!.mails).toHaveLength(1);
    reads.work = { gmail: [{ index: 0, error: "signed-out" }] };
    expect(await conn.detectGmail("work")).toEqual({ gmail: null, signedOut: true });
    expect((await data<MailsEntry>("mails")).profiles.work!.mails).toHaveLength(1);
    conn.stop();
  });

  it("Gmail is read only once connected; forgetGmail erases and stops it", async () => {
    const { h, readConnections } = harvest({ work: { gmail: [{ index: 0, xml: atom(0) }, { index: 9, xml: atom(9) }] } });
    const conn = await h;
    await conn.started;
    expect(readConnections.mock.calls.filter((c) => c[1] === "gmail")).toEqual([]);
    expect(await conn.state()).toEqual([{ id: "work", gmail: null, signedOut: false, outlook: null }]);
    // An index past /u/5 is never parsed (its address would go into a link).
    expect(await conn.detectGmail("work")).toEqual({ gmail: [{ address: "compte0@gmail.com" }], signedOut: false });
    expect(await conn.detectGmail("other")).toEqual({ gmail: null, signedOut: false });
    await conn.refresh("work");
    expect(readConnections.mock.calls.filter((c) => c[1] === "gmail")).toHaveLength(2);
    await conn.forgetGmail("work");
    expect((await data("mails")).profiles).toEqual({});
    await conn.refresh("work");
    expect(readConnections.mock.calls.filter((c) => c[1] === "gmail")).toHaveLength(2);
    conn.stop();
  });

  it("a calendar error stores the host-only message and keeps the other calendars' events", async () => {
    const { h } = harvest({
      work: {
        calendars: [
          { id: "a", name: "Travail", host: "calendar.google.com", error: "not-calendar" },
          { id: "b", name: "Cassé", host: "outlook.office365.com", ics: "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:pas une date" },
          { id: "c", name: "Perso", host: "p.example", ics: ics("Dentiste") },
        ],
      },
    });
    const conn = await h;
    await conn.started;
    const e = (await data<AgendaEntry>("agenda")).profiles.work!;
    expect(e.events.map((x) => [x.title, x.calendar, x.visio?.url])).toEqual([["Dentiste", "Perso", "https://meet.google.com/abc-defg-hij"]]);
    expect(e.errors).toEqual([
      { calendar: "Travail", message: "host-connections-calendar-not-calendar(calendar.google.com)" },
      { calendar: "Cassé", message: "host-connections-calendar-unreadable(outlook.office365.com)" },
    ]);
    expect(JSON.stringify(e)).not.toContain("ics");
    conn.stop();
  });

  it("a profile with no calendar left, or no longer readable, loses its entry", async () => {
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { calendars: [{ id: "a", name: "T", host: "h", ics: ics("Point") }] }, perso: { calendars: [{ id: "b", name: "P", host: "h", ics: ics("X") }] } };
    const { h } = harvest(reads);
    const conn = await h;
    await conn.started;
    expect(Object.keys((await data("agenda")).profiles).sort()).toEqual(["perso", "work"]);
    reads.work = { calendars: [] };
    await conn.refresh("work");
    delete reads.perso;
    await conn.refresh("perso");
    expect((await data("agenda")).profiles).toEqual({});
    conn.stop();
  });

  it("harvest runs at start, every 10 min (agenda) and 5 min (mails), and on refresh(profile)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { h, readConnections } = harvest({ work: { calendars: [{ id: "a", name: "T", host: "h", ics: ics("Point") }], gmail: [{ index: 0, xml: atom(0) }] } }, ["work"]);
    const conn = await h;
    await conn.started;
    const count = (k: string) => readConnections.mock.calls.filter((c) => c[1] === k).length;
    expect([count("calendars"), count("gmail")]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.waitFor(() => expect([count("calendars"), count("gmail")]).toEqual([1, 2]));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.waitFor(() => expect([count("calendars"), count("gmail")]).toEqual([2, 3]));
    await conn.refresh("work");
    expect([count("calendars"), count("gmail")]).toEqual([3, 4]);
    conn.stop();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect([count("calendars"), count("gmail")]).toEqual([3, 4]);
  });

  it("a kind is read only while its built-in widget is on the home; its data stays until its connection goes", async () => {
    const on = new Set<string>(["agenda"]);
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { calendars: [{ id: "a", name: "T", host: "h", ics: ics("Point") }], gmail: [{ index: 0, xml: atom(0) }] } };
    const { h, readConnections } = harvest(reads, ["work"], async (k) => on.has(k));
    const conn = await h;
    await conn.started;
    const count = (k: string) => readConnections.mock.calls.filter((c) => c[1] === k).length;
    expect([count("calendars"), count("gmail")]).toEqual([1, 0]);
    on.delete("agenda");
    await conn.refresh();
    expect([count("calendars"), count("gmail")]).toEqual([1, 0]);
    expect(Object.keys((await data("agenda")).profiles)).toEqual(["work"]);
    // A changed calendar list with no tile: no read, and the old entry goes.
    await conn.refresh("work");
    expect([count("calendars"), count("gmail")]).toEqual([1, 0]);
    expect((await data("agenda")).profiles).toEqual({});
    on.add("mails");
    await conn.refresh("work");
    expect([count("calendars"), count("gmail")]).toEqual([1, 1]);
    conn.stop();
  });

  it("builtinShown: only the shipped widget in its own folder counts", async () => {
    expect(await builtinShown(c, widgetsFolder, "agenda")).toBe(false);
    await placeAgenda();
    expect(await builtinShown(c, widgetsFolder, "agenda")).toBe(true);
    await writeFile(join(c.widgets, "agenda", "display.html"), "<p>changed</p>");
    expect(await builtinShown(c, widgetsFolder, "agenda")).toBe(false);
  });

  it("no workshop call is made", async () => {
    // The bridge throws on anything but readConnections and loginProfiles; startConnections takes no workshop at all.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { h, onChange } = harvest({ work: { calendars: [{ id: "a", name: "T", host: "h", ics: ics("Point") }], gmail: [{ index: 0, xml: atom(0) }] } }, ["work"]);
    const conn = await h;
    await conn.started;
    await conn.refresh();
    await conn.detectGmail("work");
    await conn.state();
    expect(errors).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalled();
    errors.mockRestore();
    conn.stop();
  });
});

/** An Outlook web snapshot (Task 3's fields) with one unread conversation. */
const snap = (account: string, o: { subject?: string; date?: string; unread?: number; id?: string } = {}) => ({
  account,
  inboxUnread: o.unread ?? 4,
  rowCount: 1,
  focused: false,
  conversations: [{ id: o.id ?? "AAQk1", subject: o.subject ?? "Réunion", from: { name: "Marc", address: "marc@example.com" }, date: o.date ?? "2026-11-28T07:30:00Z", preview: "p", unread: true }],
});
const stateFile = async () => JSON.parse(await readFile(join(folder, "state.json"), "utf8")) as { gmail: string[]; outlook?: Record<string, OutlookKind[]> };
const outlookCalls = (rc: ReturnType<typeof fakeBridge>["readConnections"]) => rc.mock.calls.filter((c) => c[1] === "outlook").map((c) => c[3]);

describe("Outlook", () => {
  it("detection records perso only when pro redirects to sign-in", async () => {
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }, { kind: "pro", error: "signed-out" }] } };
    const { h, readConnections } = harvest(reads);
    const conn = await h;
    await conn.started;
    expect(outlookCalls(readConnections)).toEqual([]);
    expect(await conn.detectOutlook("work")).toEqual({ outlook: [{ kind: "perso", address: "ana@outlook.fr" }] });
    expect(outlookCalls(readConnections)).toEqual([["perso", "pro"]]);
    expect((await stateFile()).outlook).toEqual({ work: ["perso"] });
    const e = (await data<MailsEntry>("mails")).profiles.work!;
    // Never read on the work address: no pro account, nothing signed out.
    expect(e.accounts).toEqual([{ provider: "outlook", kind: "perso", address: "ana@outlook.fr", unread: 4, others: null, signedOut: false, stale: false, changed: false }]);
    expect([e.signedOut, e.stale, e.unread]).toEqual([false, false, 4]);
    expect(e.mails.map((m) => m.link)).toEqual(["https://outlook.live.com/mail/0/inbox/id/AAQk1"]);
    expect(await conn.state()).toEqual([{ id: "work", gmail: null, signedOut: false, outlook: [{ kind: "perso", address: "ana@outlook.fr", signedOut: false, changed: false }] }]);
    // Nothing found: nothing recorded, no entry for that profile.
    reads.perso = { outlook: [{ kind: "perso", error: "signed-out" }, { kind: "pro", snapshot: null }] };
    expect(await conn.detectOutlook("perso")).toEqual({ outlook: null });
    expect((await stateFile()).outlook).toEqual({ work: ["perso"] });
    expect((await data("mails")).profiles.perso).toBeUndefined();
    conn.stop();
  });

  it("periodic read never reads an unrecorded kind", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { h, readConnections } = harvest({ work: { outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }, { kind: "pro", snapshot: snap("ana@corp.fr") }] } }, [], undefined, { work: ["perso"] });
    const conn = await h;
    await conn.started;
    await conn.refresh("work");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.waitFor(() => expect(outlookCalls(readConnections)).toHaveLength(3));
    expect(outlookCalls(readConnections)).toEqual([["perso"], ["perso"], ["perso"]]);
    // A pro snapshot the session gave anyway is not kept.
    expect((await data<MailsEntry>("mails")).profiles.work!.accounts.map((a) => a.kind)).toEqual(["perso"]);
    conn.stop();
  });

  it("Gmail and Outlook mails merge newest first, unread summed", async () => {
    const { h } = harvest({ work: { gmail: [{ index: 0, xml: atom(0) }], outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr", { date: "2026-11-28T07:30:00Z" }) }, { kind: "pro", snapshot: snap("ana@corp.fr", { date: "2026-11-28T06:00:00Z", unread: 10, subject: "Budget" }) }] } }, ["work"], undefined, { work: ["perso", "pro"] });
    const conn = await h;
    await conn.started;
    const e = (await data<MailsEntry>("mails")).profiles.work!;
    expect(e.unread).toBe(2 + 4 + 10);
    expect(e.mails.map((m) => [m.account, m.subject])).toEqual([["ana@outlook.fr", "Réunion"], ["compte0@gmail.com", "Bonjour"], ["ana@corp.fr", "Budget"]]);
    expect(e.accounts.map((a) => [a.provider, a.kind, a.address])).toEqual([["gmail", undefined, "compte0@gmail.com"], ["outlook", "perso", "ana@outlook.fr"], ["outlook", "pro", "ana@corp.fr"]]);
    expect(e.mails.find((m) => m.subject === "Budget")!.link).toBe("https://outlook.office.com/mail/inbox/id/AAQk1");
    conn.stop();
  });

  it("the home's mails carry each provider's unread (« 16 Gmail · 13 502 Outlook »), null without such an account, and the tile drops that figure", async () => {
    await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", "mails"), join(c.widgets, "mails"), { recursive: true });
    const { h } = harvest({ work: { gmail: [{ index: 0, xml: atom(0) }], outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }, { kind: "pro", snapshot: snap("ana@corp.fr", { unread: 10 }) }] }, perso: { gmail: [{ index: 0, xml: atom(1) }] } }, ["work", "perso"], undefined, { work: ["perso", "pro"] });
    const conn = await h;
    await conn.started;
    const shown = async (profile: string) => (await connectionsView(await homeOf(), profile, folder)).state.widgets[0] as { data: MailsEntry };
    expect((await shown("work")).data).toMatchObject({ unread: 16, unreadGmail: 2, unreadOutlook: 14 });
    const gmailOnly = (await shown("perso")).data;
    expect([gmailOnly.unreadGmail, gmailOnly.unreadOutlook]).toEqual([2, null]);
    const resume = parseResume(await readFile(join(DEFAULT_TEMPLATES, "fr", "widgets", "mails", "resume.json"), "utf8"));
    if ("errors" in resume) throw new Error(resume.errors.join("; "));
    const figures = (d: unknown) => { const r = resolveResume(resume, d, { now: NOW }); if ("errors" in r) throw new Error(r.errors.join("; ")); return r.figures.map((f) => `${f.value} ${f.label}`); };
    expect(figures((await shown("work")).data)).toEqual(["2 Gmail", "14 Outlook"]);
    expect(figures(gmailOnly)).toEqual(["2 Gmail"]);
    conn.stop();
  });

  it("an Outlook snapshot of unknown shape marks that account changed and keeps its last mails", async () => {
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { gmail: [{ index: 0, xml: atom(0) }], outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }] } };
    const { h } = harvest(reads, ["work"], undefined, { work: ["perso"] });
    const conn = await h;
    await conn.started;
    const first = (await data<MailsEntry>("mails")).profiles.work!;
    // Loaded without Outlook's data, an unknown shape, rows with none mapped: all « Outlook a changé ».
    for (const snapshot of [null, { foo: 1 }, { ...snap("ana@outlook.fr"), rowCount: 25, conversations: [] }]) {
      reads.work = { ...reads.work, outlook: [{ kind: "perso", snapshot }] };
      await conn.refresh("work");
      const e = (await data<MailsEntry>("mails")).profiles.work!;
      expect(e.mails).toEqual(first.mails);
      expect(e.unread).toBe(6);
      expect(e.accounts.find((a) => a.provider === "outlook")).toMatchObject({ address: "ana@outlook.fr", unread: 4, changed: true, stale: true, signedOut: false });
      expect(e.accounts.find((a) => a.provider === "gmail")).toMatchObject({ stale: false, signedOut: false });
      expect([e.stale, e.signedOut]).toEqual([true, false]);
      expect((await conn.state())[0]!.outlook).toEqual([{ kind: "perso", address: "ana@outlook.fr", signedOut: false, changed: true }]);
    }
    // A good read again clears it.
    reads.work = { ...reads.work, outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }] };
    await conn.refresh("work");
    expect((await data<MailsEntry>("mails")).profiles.work!.accounts.find((a) => a.provider === "outlook")).toMatchObject({ changed: false, stale: false });
    conn.stop();
  });

  it("Outlook signed out does not mark Gmail signed out", async () => {
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { gmail: [{ index: 0, xml: atom(0) }], outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }] } };
    const { h } = harvest(reads, ["work"], undefined, { work: ["perso"] });
    const conn = await h;
    await conn.started;
    reads.work = { ...reads.work, outlook: [{ kind: "perso", error: "signed-out" }] };
    await conn.refresh("work");
    const e = (await data<MailsEntry>("mails")).profiles.work!;
    expect(e.accounts.map((a) => [a.provider, a.signedOut, a.stale])).toEqual([["gmail", false, false], ["outlook", true, true]]);
    expect(e.mails).toHaveLength(2);
    expect(await conn.state()).toEqual([{ id: "work", gmail: [{ address: "compte0@gmail.com" }], signedOut: false, outlook: [{ kind: "perso", address: "ana@outlook.fr", signedOut: true, changed: false }] }]);
    // And the other way round.
    reads.work = { gmail: [{ index: 0, error: "signed-out" }], outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }] };
    await conn.refresh("work");
    expect((await data<MailsEntry>("mails")).profiles.work!.accounts.map((a) => [a.provider, a.signedOut])).toEqual([["gmail", true], ["outlook", false]]);
    conn.stop();
  });

  it("old state.json and mails.json (Gmail only, no provider) still read", async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "state.json"), JSON.stringify({ gmail: ["work"] }));
    const old = { accounts: [{ index: 0, address: "compte0@gmail.com", unread: 2 }], unread: 2, mails: [{ account: "compte0@gmail.com", from: "Léa", subject: "Ancien", excerpt: "", date: "2026-11-27T07:00:00Z", link: "https://mail.google.com/mail/u/0/#inbox/1" }], signedOut: false, stale: false, at: "2026-11-27T08:00:00.000Z" };
    await writeFile(join(folder, "mails.json"), JSON.stringify({ profiles: { work: old } }));
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { gmail: [{ index: 0, error: "unreachable" }], outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }] } };
    const f = fakeBridge(reads);
    const conn = startConnections({ bridge: f.bridge, folder, profiles: async () => ["work"], say, clock: () => NOW, onChange: vi.fn(), shown: async () => true });
    await conn.started;
    expect(outlookCalls(f.readConnections)).toEqual([]);
    const kept = (await data<MailsEntry>("mails")).profiles.work!;
    expect(kept.mails).toEqual(old.mails);
    expect(kept.accounts).toEqual([{ provider: "gmail", index: 0, address: "compte0@gmail.com", unread: 2, signedOut: false, stale: true }]);
    expect(await conn.state()).toEqual([{ id: "work", gmail: [{ address: "compte0@gmail.com" }], signedOut: false, outlook: null }]);
    await conn.detectOutlook("work");
    const e = (await data<MailsEntry>("mails")).profiles.work!;
    expect(e.mails.map((m) => m.subject)).toEqual(["Réunion", "Ancien"]);
    expect(e.unread).toBe(6);
    expect(await stateFile()).toEqual({ gmail: ["work"], outlook: { work: ["perso"] } });
    conn.stop();
  });

  it("forgetOutlook drops that kind's account and mails only", async () => {
    const { h, readConnections } = harvest({ work: { gmail: [{ index: 0, xml: atom(0) }], outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }, { kind: "pro", snapshot: snap("ana@corp.fr", { subject: "Budget" }) }] } }, ["work"], undefined, { work: ["perso", "pro"] });
    const conn = await h;
    await conn.started;
    await conn.forgetOutlook("work", "pro");
    let e = (await data<MailsEntry>("mails")).profiles.work!;
    expect(e.accounts.map((a) => a.kind ?? a.provider)).toEqual(["gmail", "perso"]);
    expect(e.mails.map((m) => m.subject).sort()).toEqual(["Bonjour", "Réunion"]);
    expect(e.unread).toBe(6);
    expect(await stateFile()).toEqual({ gmail: ["work"], outlook: { work: ["perso"] } });
    readConnections.mockClear();
    await conn.refresh("work");
    expect(outlookCalls(readConnections)).toEqual([["perso"]]);
    await conn.forgetOutlook("work", "perso");
    e = (await data<MailsEntry>("mails")).profiles.work!;
    expect(e.accounts.map((a) => a.provider)).toEqual(["gmail"]);
    expect((await conn.state())[0]!.outlook).toBeNull();
    // Gmail forgotten too: nothing of the profile is left.
    await conn.forgetGmail("work");
    expect((await data("mails")).profiles).toEqual({});
    conn.stop();
  });

  it("Gmail failing before any Gmail account is known keeps « Se connecter » through Outlook writes; a Gmail success or forgetGmail clears it", async () => {
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { gmail: [{ index: 0, error: "signed-out" }], outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }] } };
    const { h } = harvest(reads, ["work"], undefined, { work: ["perso"] });
    const conn = await h;
    await conn.started;
    await conn.refresh("work");
    const e = (await data<MailsEntry>("mails")).profiles.work!;
    expect(e.accounts.map((a) => a.provider)).toEqual(["outlook"]);
    expect([e.signedOut, e.stale, e.gmailFailed]).toEqual([true, true, { signedOut: true }]);
    expect((await conn.state())[0]).toMatchObject({ gmail: [], signedOut: true });
    reads.work = { ...reads.work, gmail: [{ index: 0, xml: atom(0) }] };
    await conn.refresh("work");
    const ok = (await data<MailsEntry>("mails")).profiles.work!;
    expect([ok.signedOut, ok.stale, ok.gmailFailed]).toEqual([false, false, undefined]);
    reads.work = { ...reads.work, gmail: [{ index: 0, error: "signed-out" }] };
    await conn.forgetGmail("work");
    await conn.refresh("work");
    const gone = (await data<MailsEntry>("mails")).profiles.work!;
    expect([gone.signedOut, gone.gmailFailed, gone.accounts.map((a) => a.provider)]).toEqual([false, undefined, ["outlook"]]);
    // Forgotten while failed: forgetGmail clears the flag too.
    await setGmailFailed();
    await conn.forgetGmail("work");
    expect((await data<MailsEntry>("mails")).profiles.work!.gmailFailed).toBeUndefined();
    conn.stop();
    async function setGmailFailed() {
      const d = await data<MailsEntry>("mails");
      d.profiles.work!.gmailFailed = { signedOut: true };
      await writeFile(join(folder, "mails.json"), JSON.stringify(d));
    }
  });

  it("an old entry with no account, signed out, still shows Gmail signed out", async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "mails.json"), JSON.stringify({ profiles: { work: { accounts: [], unread: 0, mails: [], signedOut: true, stale: true, at: "2026-11-27T08:00:00.000Z" } } }));
    const { h } = harvest({ work: { outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }] } }, ["work"], async () => false, { work: ["perso"] });
    const conn = await h;
    await conn.started;
    expect((await conn.state())[0]).toMatchObject({ gmail: [], signedOut: true });
    conn.stop();
  });

  it("detection records the kind before its account is written", async () => {
    const { h, onChange } = harvest({ work: { outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }, { kind: "pro", error: "signed-out" }] } });
    const conn = await h;
    await conn.started;
    const seen: unknown[] = [];
    onChange.mockImplementation(() => seen.push(JSON.parse(readFileSync(join(folder, "state.json"), "utf8")).outlook));
    await conn.detectOutlook("work");
    expect(seen).toEqual([{ work: ["perso"] }]);
    conn.stop();
  });

  it("a private-space profile drops the entry", async () => {
    const reads: Record<string, Partial<ConnectionsRead>> = { work: { outlook: [{ kind: "perso", snapshot: snap("ana@outlook.fr") }] } };
    const { h } = harvest(reads, [], undefined, { work: ["perso"] });
    const conn = await h;
    await conn.started;
    expect((await data("mails")).profiles.work).toBeDefined();
    delete reads.work;
    await conn.refresh("work");
    expect((await data("mails")).profiles).toEqual({});
    expect(await conn.detectOutlook("work")).toEqual({ outlook: null });
    expect(await conn.detectOutlook("other")).toEqual({ outlook: null });
    conn.stop();
  });
});
