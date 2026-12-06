import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { IMPORTED_SPACE, TITLE_MAX } from "../../core/history";
import { parseVisitRecordId, sameVisit, validClear, validVisit, visitData, visitRecordId, type OwnRow } from "../../core/sync/history";

const row: OwnRow = { url: "https://a.test/x", spaceId: "s1", title: "T", lastVisit: "2026-01-01T00:00:00.000Z", userVisits: 3, private: false };
const pub = new Set(["s1"]);
const good = { url: row.url, spaceId: "s1", title: "T", lastVisit: row.lastVisit, visits: 3 };

describe("visit record id", () => {
  test("hash and bounds", () => {
    const url = "https://a.test/" + "x".repeat(2033);
    const id = visitRecordId("dev1", "s1", url);
    expect(id).toBe("dev1:" + createHash("sha256").update("s1\n" + url).digest("hex").slice(0, 32));
    expect(id.length).toBeLessThanOrEqual(256);
    expect(parseVisitRecordId(id)?.device).toBe("dev1");
    expect(parseVisitRecordId("nope")).toBeNull();
  });
});

describe("visitData", () => {
  test("rows that must not sync", () => {
    for (const r of [
      { ...row, userVisits: 0 }, { ...row, private: true }, { ...row, spaceId: "s2" }, { ...row, spaceId: IMPORTED_SPACE },
      { ...row, url: "ftp://a.test/" }, { ...row, url: "about:blank" }, { ...row, url: "https://a.test/" + "x".repeat(2040) },
    ]) expect(visitData(r, new Set(["s1", IMPORTED_SPACE]))).toBeNull();
  });
  test("a good row, title cut", () => {
    expect(visitData({ ...row, title: "t".repeat(TITLE_MAX + 5) }, pub)).toEqual({ ...good, title: "t".repeat(TITLE_MAX) });
  });
});

describe("validVisit", () => {
  test("rejects", () => {
    const { url: _u, ...noUrl } = good;
    for (const d of [null, noUrl, { ...good, visits: 0 }, { ...good, visits: 1.5 }, { ...good, lastVisit: "x" }, { ...good, lastVisit: "2026-01-01" }, { ...good, lastVisit: "2026-01-01T00:00:00+02:00" },
      { ...good, url: "javascript:alert(1)" }, { ...good, title: "t".repeat(TITLE_MAX + 1) }]) expect(validVisit(d)).toBeNull();
  });
  test("accepts", () => expect(validVisit(good)).toEqual(good));
});

describe("validClear", () => {
  const at = "2026-02-01T00:00:00.000Z";
  test("accepts", () => {
    expect(validClear({ from: null, at })).toEqual({ from: null, at });
    expect(validClear({ from: "2026-01-01T00:00:00.000Z", at })).not.toBeNull();
  });
  test("rejects", () => {
    expect(validClear({ from: "2026-03-01T00:00:00.000Z", at })).toBeNull();
    expect(validClear({ from: "x", at })).toBeNull();
    expect(validClear({ from: null, at: "x" })).toBeNull();
    expect(validClear({ from: null, at: "Sun, 01 Feb 2026 00:00:00 GMT" })).toBeNull();
  });
});

test("sameVisit", () => {
  expect(sameVisit(good, { ...good })).toBe(true);
  expect(sameVisit(good, { ...good, visits: 4 })).toBe(false);
  expect(sameVisit(good, null)).toBe(false);
});
