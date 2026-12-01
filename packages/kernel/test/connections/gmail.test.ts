import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseGmailAtom } from "../../src/connections/gmail.js";
import { cpuMs } from "../helpers/cpu.js";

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

  it("an entry without its end, or nested starts, keeps the regex semantics", () => {
    const head = "<fullcount>2</fullcount>";
    expect(parseGmailAtom(`${head}<entry><title>A</title></entry><entry><title>B</title>`, 0)!.mails.map((m) => m.subject)).toEqual(["A"]);
    expect(parseGmailAtom(`${head}<entry>x<entry><title x="1">B</title></entry>`, 0)!.mails.map((m) => m.subject)).toEqual(["B"]);
  });

  it("many unclosed entries or tags are linear", () => {
    // Before the fix: 2.2 s and 1.9 s of CPU on an M5 Pro (each start rescanned to the end).
    const head = "<fullcount>1</fullcount><entry>";
    expect(cpuMs(() => expect(parseGmailAtom(head + "<entry>a".repeat(125_000), 0)!.mails).toEqual([]))).toBeLessThan(250);
    expect(cpuMs(() => expect(parseGmailAtom(head + "<title ".repeat(30_000) + "</entry>", 0)!.mails[0]!.subject).toBe(""))).toBeLessThan(250);
    expect(cpuMs(() => expect(parseGmailAtom(head + "<link ".repeat(20_000) + "</entry>", 0)!.mails[0]!.link).toContain("#inbox"))).toBeLessThan(250);
    expect(cpuMs(() => expect(parseGmailAtom(`<fullcount>0</fullcount><title>${"a".repeat(100_000)}</title>`, 0)!.address).toBe(""))).toBeLessThan(250);
  });
});
