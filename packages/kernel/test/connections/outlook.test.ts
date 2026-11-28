import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseOutlook } from "../../src/connections/outlook.js";

const perso = JSON.parse(readFileSync(new URL("./fixtures/outlook-perso.json", import.meta.url), "utf8"));
const conv = (id: string) => ({ id, subject: "S", from: { name: "N", address: "a@b.c" }, date: "2026-11-28T10:00:00Z", preview: "p", unread: true });

describe("parseOutlook", () => {
  it("parses unread conversations newest first", () => {
    const a = parseOutlook(perso, "perso")!;
    expect(a.mails.length).toBe(2);
    expect(a.mails.map((m) => m.subject)).toEqual(["Newest unread", "Older unread"]);
    expect(a.mails[0]!.link).toBe("https://outlook.live.com/mail/0/inbox/id/" + encodeURIComponent("AAQk3"));
    expect(a.unread).toBe(13502);
    expect(a.address).toBe("ana@outlook.fr");
    expect(a.mails[0]!.from).toBe("Dee");
  });
  it("others is the banner figure when focused and a short non-zero count string", () => {
    expect(parseOutlook(perso, "perso")!.others).toBe("12");
    expect(parseOutlook({ ...perso, othersNew: "99+" }, "perso")!.others).toBe("99+");
  });
  it("others is null when not focused, missing, zero or malformed", () => {
    for (const patch of [{ focused: false }, { othersNew: undefined }, { othersNew: "0" }, { othersNew: "0+" }, { othersNew: "1234" }, { othersNew: "12 nouveaux" }, { othersNew: 12 }])
      expect(parseOutlook({ ...perso, ...patch }, "perso")!.others).toBeNull();
  });
  it("work account links use outlook.office.com/mail/inbox/id/", () => {
    expect(parseOutlook(perso, "pro")!.mails[0]!.link).toBe("https://outlook.office.com/mail/inbox/id/AAQk3");
  });
  it("null on an unknown shape", () => {
    expect(parseOutlook(null, "perso")).toBeNull();
    expect(parseOutlook({ ...perso, inboxUnread: undefined }, "perso")).toBeNull();
    expect(parseOutlook({ ...perso, inboxUnread: "5" }, "perso")).toBeNull();
    expect(parseOutlook({ ...perso, inboxUnread: -3 }, "perso")).toBeNull();
    expect(parseOutlook({ ...perso, inboxUnread: 2.5 }, "perso")).toBeNull();
    expect(parseOutlook({ ...perso, conversations: {} }, "perso")).toBeNull();
  });
  it("null when the shown view has rows and unread mail but none of its rows mapped (« Outlook a changé », never « 0 non lus »)", () => {
    expect(parseOutlook({ ...perso, rowCount: 25, conversations: [] }, "perso")).toBeNull();
    // An empty inbox, a view with no rows, or nothing unread is a real answer.
    expect(parseOutlook({ ...perso, rowCount: 0, conversations: [] }, "perso")!.mails).toEqual([]);
    expect(parseOutlook({ ...perso, inboxUnread: 0, rowCount: 25, conversations: [] }, "perso")!.unread).toBe(0);
    expect(parseOutlook({ ...perso, rowCount: 25 }, "perso")!.mails).toHaveLength(2);
  });
  it('address falls back to "" when the snapshot has none', () => {
    expect(parseOutlook({ ...perso, account: undefined }, "perso")!.address).toBe("");
  });
  it("ids with + / = are URI-encoded", () => {
    expect(parseOutlook({ ...perso, conversations: [conv("A+b/c=")] }, "perso")!.mails[0]!.link).toBe("https://outlook.live.com/mail/0/inbox/id/A%2Bb%2Fc%3D");
  });
  it("skips conversations without id or subject, caps at 20", () => {
    const many = Array.from({ length: 25 }, (_, i) => conv("i" + i));
    const a = parseOutlook({ ...perso, conversations: [{ ...conv("x"), subject: undefined }, { ...conv(""), id: 5 }, ...many] }, "perso")!;
    expect(a.mails.length).toBe(20);
  });
});
