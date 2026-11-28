import { describe, expect, it } from "vitest";
import { shapeOutlook } from "../core/agent/outlook-shape";

describe("shapeOutlook", () => {
  it("keeps only the known fields, typed and capped", () => {
    const conv = { id: "C".repeat(600), subject: "s".repeat(600), from: { name: "n".repeat(400), address: "a@x.fr", token: "t" }, date: "2026-11-28T10:00:00Z", preview: "p".repeat(400), unread: true, body: "secret" };
    const out = shapeOutlook({ account: "me@x.fr", inboxUnread: 7, rowCount: 41, focused: true, othersNew: "12+", token: "secret", conversations: [conv, ...Array.from({ length: 50 }, () => ({}))] }) as any;
    expect(Object.keys(out).sort()).toEqual(["account", "conversations", "focused", "inboxUnread", "othersNew", "rowCount"]);
    expect(out.conversations).toHaveLength(40);
    expect(out.rowCount).toBe(41);
    const c = out.conversations[0];
    expect(Object.keys(c).sort()).toEqual(["date", "from", "id", "preview", "subject", "unread"]);
    expect(Object.keys(c.from).sort()).toEqual(["address", "name"]);
    expect([c.id.length, c.subject.length, c.from.name.length, c.preview.length]).toEqual([500, 500, 300, 300]);
    expect(out.conversations[1]).toEqual({ id: undefined, subject: undefined, from: { name: undefined, address: undefined }, date: undefined, preview: undefined, unread: false });
  });

  it("wrong types become undefined or false", () => {
    expect(shapeOutlook({ account: 1, inboxUnread: "7", rowCount: "3", focused: "yes", othersNew: 3, conversations: "x" })).toEqual({ account: undefined, inboxUnread: undefined, rowCount: undefined, focused: false, othersNew: undefined, conversations: undefined });
    expect((shapeOutlook({ inboxUnread: -3 }) as any).inboxUnread).toBeUndefined();
    expect((shapeOutlook({ inboxUnread: 2.5 }) as any).inboxUnread).toBeUndefined();
    expect(shapeOutlook({ conversations: [null, 3, { unread: "true", from: "x" }] })).toMatchObject({ conversations: [{ unread: false }, { unread: false }, { unread: false, from: { name: undefined, address: undefined } }] });
  });

  it("anything but an object is null", () => {
    for (const v of [null, undefined, "{}", 3, true]) expect(shapeOutlook(v)).toBeNull();
  });
});
