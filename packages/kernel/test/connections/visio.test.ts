import { describe, expect, it } from "vitest";
import { findVisio } from "../../src/connections/visio.js";
import { cpuMs } from "../helpers/cpu.js";

describe("findVisio", () => {
  it("X-GOOGLE-CONFERENCE wins over a zoom link in DESCRIPTION", () => {
    expect(findVisio({ conference: "https://meet.google.com/abc-defg-hij", description: "https://us02web.zoom.us/j/123" })?.service).toBe("meet");
  });

  it("SafeLink-wrapped Teams link in DESCRIPTION is unwrapped", () => {
    const wrapped = "https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fteams.microsoft.com%2Fl%2Fmeetup-join%2Fxyz&data=05";
    expect(findVisio({ description: `Join ${wrapped}` })).toEqual({ service: "teams", url: "https://teams.microsoft.com/l/meetup-join/xyz" });
  });

  it("google.com/url?q= wrapped Zoom link is unwrapped", () => {
    const wrapped = "https://www.google.com/url?q=https://us02web.zoom.us/j/123456?pwd%3Dabc&sa=D";
    expect(findVisio({ description: wrapped })).toEqual({ service: "zoom", url: "https://us02web.zoom.us/j/123456?pwd=abc" });
  });

  it("a YouTube link in DESCRIPTION gives null", () => {
    expect(findVisio({ description: "https://www.youtube.com/watch?v=abc" })).toBeNull();
  });

  it("HTML DESCRIPTION is stripped before matching", () => {
    expect(findVisio({ description: '<p>Go <a href="https://meet.jit.si/room1">here</a></p>' })).toEqual({ service: "jitsi", url: "https://meet.jit.si/room1" });
  });

  it("location wins over description at equal service tier", () => {
    expect(findVisio({ location: "https://us02web.zoom.us/j/111", description: "https://us02web.zoom.us/j/222" })?.url).toBe("https://us02web.zoom.us/j/111");
  });

  it("a look-alike host does not match", () => {
    expect(findVisio({ description: "https://evilzoom.us/j/1" })).toBeNull();
    expect(findVisio({ description: "https://evilbluejeans.com/123" })).toBeNull();
    expect(findVisio({ description: "https://evilwebex.com/meet/x" })).toBeNull();
    expect(findVisio({ description: "https://meet.google.com.evil.com/abc" })).toBeNull();
    expect(findVisio({ description: "https://sub.zoom.us/j/1" })?.service).toBe("zoom");
    expect(findVisio({ description: "https://acme.webex.com/meet/bob" })?.service).toBe("webex");
    expect(findVisio({ description: "https://acme.webex.com/wbxmjs/joinservice/sites/acme/meeting/download/x?siteurl=acme" })?.service).toBe("webex");
  });

  it("entities are decoded once, in an href and in text", () => {
    expect(findVisio({ description: "https://meet.jit.si/a&amp;quot;b" })?.url).toBe("https://meet.jit.si/a&quot;b");
    const wrapped = "https://www.google.com/url?q=https://us02web.zoom.us/j/1&amp;sa=D";
    expect(findVisio({ description: `<a class="x" href="${wrapped}">Rejoindre</a>` })).toEqual({ service: "zoom", url: "https://us02web.zoom.us/j/1" });
    expect(findVisio({ description: "<A\nHREF=\"https://meet.jit.si/r2\">x</A>" })?.url).toBe("https://meet.jit.si/r2");
  });

  it("pathological tags are linear", () => {
    // Before the fix: 6.5 s, 1.9 s, 13 s and 0.9 s (the webex pattern) of CPU on an M5 Pro.
    for (const description of ["<a\t".repeat(70_000), '<a\thref=""' + 'href=""'.repeat(30_000), "<".repeat(200_000), "https://a.webex.com/".repeat(10_000)]) {
      expect(cpuMs(() => expect(findVisio({ description })).toBeNull())).toBeLessThan(250);
    }
  });
});
