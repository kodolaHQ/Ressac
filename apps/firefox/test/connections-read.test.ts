import { describe, expect, it, vi } from "vitest";
import type { BrowserState } from "../shared/model";
import { ProfileDenied } from "../chrome/shims/kernel";
import { readConnections, type ReadOutlook, type ReadRaw } from "../chrome/connections/read";

const state = { profiles: [{ id: "default" }, { id: "secret" }], spaces: [{ id: "e0", profile: "default", private: false }, { id: "e1", profile: "secret", private: true }] } as unknown as BrowserState;
const feed = (i: number) => `https://mail.google.com/mail/u/${i}/feed/atom`;
const atom = (i: number) => `<?xml version="1.0"?><feed xmlns="http://purl.org/atom/ns#"><title>compte ${i}</title><fullcount>1</fullcount></feed>`;

/** A fake readRaw: `landing[i]` is where /u/<i> ends (default: its own feed, read as an account). */
function setup(landing: Record<number, { url: string; text?: string } | Error> = {}) {
  const readRaw = vi.fn<ReadRaw>(async (url) => {
    const i = Number(/\/u\/(\d)\//.exec(url)![1]);
    const l = landing[i] ?? { url, text: atom(i) };
    if (l instanceof Error) throw l;
    return { url: l.url, text: l.text ?? "" };
  });
  const calendars = { readCalendars: vi.fn(async (profile: string) => [{ id: "c1", name: `agenda ${profile}`, host: "example.test", ics: "BEGIN:VCALENDAR" }]) };
  const readOutlook = vi.fn<ReadOutlook>(async (url) => ({ url, snapshot: { inboxUnread: 1 } }));
  const only = (profile: string, kind: "calendars" | "gmail") => readConnections({ state }, profile, kind, { readRaw, readOutlook, calendars });
  // Both kinds, one after the other, as the host's two harvests.
  const read = async (profile: string) => ({ calendars: (await only(profile, "calendars")).calendars, gmail: (await only(profile, "gmail")).gmail });
  return { readRaw, calendars, read, only };
}

describe("readConnections (chrome)", () => {
  it("gmail detection stops at the first index that redirects", async () => {
    // As readRaw answers a redirect it stopped before it went out (only the feed itself loads): its target, no text.
    const { read, readRaw } = setup({ 2: { url: "https://mail.google.com/mail/u/0/", text: "" } });
    const r = await read("default");
    expect(r.gmail).toEqual([
      { index: 0, xml: atom(0) },
      { index: 1, xml: atom(1) },
    ]);
    expect(readRaw.mock.calls.map((c) => c[0])).toEqual([feed(0), feed(1), feed(2)]);
    for (const c of readRaw.mock.calls) expect(c[1]).toEqual({ profile: "default", domains: ["mail.google.com"] });
    expect(r.calendars).toEqual([{ id: "c1", name: "agenda default", host: "example.test", ics: "BEGIN:VCALENDAR" }]);
  });

  it("reads at most /u/5", async () => {
    const { read, readRaw } = setup();
    expect((await read("default")).gmail.map((g) => g.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(readRaw).toHaveBeenCalledTimes(6);
  });

  it("u/0 redirected to accounts.google.com gives signed-out", async () => {
    const { read, readRaw } = setup({ 0: { url: "https://accounts.google.com/ServiceLogin?service=mail" } });
    expect((await read("default")).gmail).toEqual([{ index: 0, error: "signed-out" }]);
    expect(readRaw).toHaveBeenCalledTimes(1);
  });

  it("a feed address that answers no feed is not an account", async () => {
    const { read } = setup({ 1: { url: feed(1), text: "<html>Unauthorized</html>" } });
    expect((await read("default")).gmail).toEqual([{ index: 0, xml: atom(0) }]);
  });

  it("a failed read is unreachable and ends the detection", async () => {
    const { read, readRaw } = setup({ 1: new Error("Page trop lente : 30 s dépassées") });
    expect((await read("default")).gmail).toEqual([
      { index: 0, xml: atom(0) },
      { index: 1, error: "unreachable" },
    ]);
    expect(readRaw).toHaveBeenCalledTimes(2);
  });

  it("readConnections refuses a profile used by a private space", async () => {
    const { read, readRaw, calendars } = setup();
    await expect(read("secret")).rejects.toBeInstanceOf(ProfileDenied);
    await expect(read("inconnu")).rejects.toBeInstanceOf(ProfileDenied);
    expect(readRaw).not.toHaveBeenCalled();
    expect(calendars.readCalendars).not.toHaveBeenCalled();
  });

  it("reads one kind only: no Gmail read for the calendars, no calendar for Gmail", async () => {
    const { only, readRaw, calendars } = setup();
    expect((await only("default", "calendars")).gmail).toEqual([]);
    expect(readRaw).not.toHaveBeenCalled();
    expect((await only("default", "gmail")).calendars).toEqual([]);
    expect(calendars.readCalendars).toHaveBeenCalledTimes(1);
  });

  it("a profile that turns private during a read: ProfileDenied, not a partial result", async () => {
    const { read } = setup({ 0: new ProfileDenied("default") });
    await expect(read("default")).rejects.toBeInstanceOf(ProfileDenied);
  });

  describe("outlook", () => {
    const PERSO = "https://outlook.live.com/mail/0/";
    const PRO = "https://outlook.office.com/mail/";
    function outlook(answer: (url: string) => Promise<{ url: string; snapshot: unknown }>) {
      const readRaw = vi.fn<ReadRaw>();
      const calendars = { readCalendars: vi.fn(async () => []) };
      const readOutlook = vi.fn<ReadOutlook>(answer);
      const read = (profile: string, kinds?: ("perso" | "pro")[]) => readConnections({ state }, profile, "outlook", { readRaw, readOutlook, calendars }, undefined, kinds);
      return { read, readOutlook, readRaw, calendars };
    }

    it("reads only the asked kinds at their fixed addresses with their domains", async () => {
      const { read, readOutlook, readRaw, calendars } = outlook(async (url) => ({ url, snapshot: { inboxUnread: url === PERSO ? 3 : 5 } }));
      const both = await read("default");
      expect(both.outlook).toEqual([
        { kind: "perso", snapshot: { inboxUnread: 3 } },
        { kind: "pro", snapshot: { inboxUnread: 5 } },
      ]);
      expect(both.gmail).toEqual([]);
      expect(both.calendars).toEqual([]);
      expect(readOutlook.mock.calls.map((c) => [c[0], c[1]])).toEqual([
        [PERSO, { profile: "default", domains: ["outlook.live.com"] }],
        [PRO, { profile: "default", domains: ["outlook.office.com"] }],
      ]);
      readOutlook.mockClear();
      expect((await read("default", ["pro"])).outlook).toEqual([{ kind: "pro", snapshot: { inboxUnread: 5 } }]);
      expect(readOutlook.mock.calls.map((c) => c[0])).toEqual([PRO]);
      expect(readRaw).not.toHaveBeenCalled();
      expect(calendars.readCalendars).not.toHaveBeenCalled();
    });

    it("a loaded page without the data keeps its null snapshot (Outlook changed)", async () => {
      const { read } = outlook(async (url) => ({ url, snapshot: null }));
      expect((await read("default", ["perso"])).outlook).toEqual([{ kind: "perso", snapshot: null }]);
    });

    it("a redirect off the address is signed-out", async () => {
      // As readOutlook answers a navigation it stopped before it went out: its target, no snapshot.
      const { read } = outlook(async (url) =>
        url === PERSO ? { url: "https://login.live.com/login.srf?wa=wsignin1.0", snapshot: undefined } : { url: "https://login.microsoftonline.com/common/oauth2", snapshot: undefined },
      );
      expect((await read("default")).outlook).toEqual([
        { kind: "perso", error: "signed-out" },
        { kind: "pro", error: "signed-out" },
      ]);
    });

    it("a navigation blocked on Outlook's own host is a changed page, not signed-out", async () => {
      const { read } = outlook(async (url) => ({ url: url === PERSO ? "https://outlook.live.com/mail/0/inbox?x=1" : "https://outlook.office.com/owa/", snapshot: undefined }));
      expect((await read("default")).outlook).toEqual([
        { kind: "perso", snapshot: null },
        { kind: "pro", snapshot: null },
      ]);
    });

    it("an aborted read rethrows, not unreachable", async () => {
      const stop = new AbortController();
      const readOutlook = vi.fn<ReadOutlook>(async () => {
        stop.abort(new Error("stopped"));
        throw new Error("stopped");
      });
      await expect(readConnections({ state }, "default", "outlook", { readRaw: vi.fn<ReadRaw>(), readOutlook, calendars: { readCalendars: vi.fn(async () => []) } }, stop.signal)).rejects.toThrow("stopped");
      expect(readOutlook).toHaveBeenCalledTimes(1);
    });

    it("a thrown read is unreachable", async () => {
      const { read } = outlook(async (url) => {
        if (url === PERSO) throw new Error("Page non chargée : NS_ERROR_UNKNOWN_HOST");
        return { url, snapshot: { inboxUnread: 0 } };
      });
      expect((await read("default")).outlook).toEqual([
        { kind: "perso", error: "unreachable" },
        { kind: "pro", snapshot: { inboxUnread: 0 } },
      ]);
    });

    it("a private-space profile is refused before and after", async () => {
      const before = outlook(async (url) => ({ url, snapshot: {} }));
      await expect(before.read("secret")).rejects.toBeInstanceOf(ProfileDenied);
      expect(before.readOutlook).not.toHaveBeenCalled();
      // The profile goes to a private space while Outlook is read: nothing leaves.
      const live = { profiles: state.profiles, spaces: [{ id: "e0", profile: "default", private: false }] } as unknown as BrowserState;
      const store = { state: live };
      const readOutlook = vi.fn<ReadOutlook>(async (url) => {
        store.state = { ...live, spaces: [{ id: "e0", profile: "default", private: true }] } as unknown as BrowserState;
        return { url, snapshot: { inboxUnread: 1 } };
      });
      await expect(readConnections(store, "default", "outlook", { readRaw: vi.fn<ReadRaw>(), readOutlook, calendars: { readCalendars: vi.fn(async () => []) } })).rejects.toBeInstanceOf(ProfileDenied);
      // A read the profile's change stopped mid-way (ProfileDenied thrown by the read) is not « unreachable ».
      const thrown = outlook(async () => {
        throw new ProfileDenied("default");
      });
      await expect(thrown.read("default")).rejects.toBeInstanceOf(ProfileDenied);
    });
  });
});
