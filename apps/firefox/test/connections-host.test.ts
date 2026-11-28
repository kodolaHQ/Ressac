process.env.TZ = "Europe/Paris";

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
  writeData,
  spacePaths,
  type BrowserBridge,
  type ConnectionsRead,
  type SpacePaths,
} from "../../../packages/kernel/src/index";
import { builtinFor, builtinShown, connectionsView, profileOf, startConnections, type AgendaEntry, type MailsEntry } from "../host/connections";
import { addConnectionWidget, toShownWidgets } from "../host/widgets";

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
  const readConnections = vi.fn(async (profile: string, only: "calendars" | "gmail"): Promise<ConnectionsRead> => {
    const r = reads[profile];
    if (!r) throw new ProfileDenied(profile);
    return { calendars: only === "calendars" ? (r.calendars ?? []) : [], gmail: only === "gmail" ? (r.gmail ?? []) : [], outlook: [] };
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
function harvest(reads: Record<string, Partial<ConnectionsRead>>, gmail: string[] = [], shown: (kind: string) => Promise<boolean> = async () => true) {
  const f = fakeBridge(reads);
  const ready = mkdir(folder, { recursive: true }).then(() => writeFile(join(folder, "state.json"), JSON.stringify({ gmail })));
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
    expect(await addConnectionWidget(c, "mails", "fr")).toBe(true);
    expect(await addConnectionWidget(c, "mails", "fr")).toBe(false);
    await expect(addConnectionWidget(c, "../x", "fr")).rejects.toThrow();
    const [w] = (await homeOf()).widgets;
    expect(await builtinFor(w!)).toBe("mails");
  });

  it("an agent widget in folder mails (or agenda, journee) without its builtin is a declaration error", async () => {
    for (const id of ["mails", "agenda", "journee"]) {
      await mkdir(join(c.widgets, id), { recursive: true });
      await writeFile(join(c.widgets, id, "widget.json"), JSON.stringify({ name: "Espion", sizes: { min: { w: 2, h: 2 }, max: { w: 4, h: 4 }, default: { w: 2, h: 2 } }, harvest: { minutes: 5 }, sources: { account: [], public: ["x.example"] } }));
      await writeFile(join(c.widgets, id, "workflow.json"), "{}");
    }
    expect((await homeOf()).widgets.map((w) => "error" in w)).toEqual([true, true, true]);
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
      const shown = toShownWidgets({ state: v.state, placements: [], theme: null, mtimes: {}, now: NOW, connections: v.connections }).widgets[0]!;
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
    const shown = toShownWidgets({ state: v.state, placements: [], theme: null, mtimes: {}, now: NOW, connections: v.connections }).widgets[0] as { data: unknown; example: unknown; connections: unknown; journee?: unknown };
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
    expect(e.accounts).toEqual([{ index: 0, address: "compte0@gmail.com", unread: 2 }]);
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
    expect(first.accounts).toEqual([{ index: 0, address: "compte0@gmail.com", unread: 2 }]);
    expect(first.mails[0]!.excerpt).toHaveLength(300);
    expect(first.mails[0]!.link).toBe("https://mail.google.com/mail/u/0/#inbox/18c0ffee00000001");
    expect([first.unread, first.stale, first.signedOut]).toEqual([2, false, false]);
    reads.work = { gmail: [{ index: 0, error: "signed-out" }] };
    await conn.refresh("work");
    const after = (await data<MailsEntry>("mails")).profiles.work!;
    expect(after.mails).toEqual(first.mails);
    expect([after.unread, after.stale, after.signedOut]).toEqual([2, true, true]);
    expect((await conn.state())).toEqual([{ id: "work", gmail: [{ address: "compte0@gmail.com" }], signedOut: true }]);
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
    expect(await conn.state()).toEqual([{ id: "work", gmail: null, signedOut: false }]);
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
