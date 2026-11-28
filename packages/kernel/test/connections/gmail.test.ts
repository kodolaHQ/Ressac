import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseGmailAtom } from "../../src/connections/gmail.js";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");

describe("parseGmailAtom", () => {
  it("reads address from the feed title, unread from fullcount, entries in order", () => {
    const a = parseGmailAtom(fx("atom-two.xml"), 0)!;
    expect(a.address).toBe("someone@gmail.com");
    expect(a.unread).toBe(7);
    expect(a.mails.map((m) => [m.from, m.subject, m.excerpt, m.date])).toEqual([
      ["Alice", "Lunch?", "Are you free at noon", "2026-11-28T07:55:00Z"],
      ["Bob", "Invoice", "Attached", "2026-11-28T07:30:00Z"],
    ]);
  });

  it("decodes entities in subject and author", () => {
    const m = parseGmailAtom(fx("atom-entities.xml"), 0)!.mails[0]!;
    expect(m.subject).toBe("Q&A <draft> café");
    expect(m.from).toBe("Renée & Co");
    expect(m.excerpt).toBe(`Tom & Jerry's "plan"`);
    expect(m.date).toBe("2026-11-28T07:56:00Z"); // no issued: falls back to modified
  });

  it("link uses message_id and the account index", () => {
    expect(parseGmailAtom(fx("atom-two.xml"), 2)!.mails[0]!.link).toBe("https://mail.google.com/mail/u/2/#inbox/18c2f0a1b2c3d4e5");
  });

  it("a message_id with other characters falls back to the inbox link", () => {
    expect(parseGmailAtom(fx("atom-entities.xml"), 1)!.mails[0]!.link).toBe("https://mail.google.com/mail/u/1/#inbox");
  });

  it("an HTML page (signed out) gives null", () => {
    expect(parseGmailAtom("<!doctype html><html><body>Sign in</body></html>", 0)).toBeNull();
  });

  it("an empty inbox gives unread 0 and no mails, localized title", () => {
    expect(parseGmailAtom(fx("atom-empty.xml"), 0)).toEqual({ index: 0, address: "vide@gmail.com", unread: 0, mails: [] });
  });
});
