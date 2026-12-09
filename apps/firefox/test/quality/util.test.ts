import { describe, expect, it, test } from "vitest";
import { claudeExpired, claudeSignedOut } from "../../quality/util.ts";

test("only Claude Code's own « not logged in » answer counts as signed out", () => {
  expect(claudeSignedOut('{"loggedIn":false,"authMethod":"none"}')).toBe(true);
  expect(claudeSignedOut('{"loggedIn":true,"email":"a@b.c"}')).toBe(false);
  // Not installed yet, or the machine not answering: keep waiting, never « Pas vérifié ».
  expect(claudeSignedOut("")).toBe(false);
  expect(claudeSignedOut("sh: claude: not found")).toBe(false);
});

describe("claudeExpired", () => {
  it("reads Claude Code's expired-login answer, not its expiry warning", () => {
    expect(claudeExpired("● Login expired · Please run /login")).toBe(true);
    expect(claudeExpired("⚠ Your login expires in 2 days · run /login to renew")).toBe(false);
  });
});
