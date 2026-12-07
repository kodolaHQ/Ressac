import { expect, it } from "vitest";
import { codeSalt, newJoinCode, normalizeCode, pairInfo, pairSalt } from "../../host/sync/code.ts";

it("a join code is three groups of four Crockford characters, fresh each time", () => {
  const c = newJoinCode();
  expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  expect(newJoinCode()).not.toBe(c);
});

it("normalizeCode uppercases, maps I/L to 1 and O to 0, drops dashes and spaces", () => {
  expect(normalizeCode("ab1o-ilxx-z9 8k")).toBe("AB1011XXZ98K");
  expect(normalizeCode("ab1o ilxx z98k")).toBe("AB1011XXZ98K");
});

it("normalizeCode refuses a wrong length or a character outside the alphabet", () => {
  expect(normalizeCode("ABCD-EFGH-JKM")).toBeNull();
  expect(normalizeCode("ABCD-EFGH-JKMNP")).toBeNull();
  expect(normalizeCode("ABCD-EFGH-JKMU")).toBeNull();
  expect(normalizeCode("")).toBeNull();
});

it("codeSalt is the normalized characters as UTF-8, whatever the typing", () => {
  expect(codeSalt("ab1o-ilxx-z98k")).toEqual(Buffer.from("AB1011XXZ98K"));
});

it("the pair salt is a slow hash of the code bound to vault, approver and joiner, never the raw code", async () => {
  const code = "ab1o-ilxx-z98k";
  const s = await pairSalt(code, "v", "a", "b");
  expect(s.length).toBe(32);
  expect(s.includes(codeSalt(code))).toBe(false);
  expect(await pairSalt("AB10-11XX-Z98K", "v", "a", "b")).toEqual(s);
  for (const other of [await pairSalt(code, "v", "c", "b"), await pairSalt(code, "v", "a", "c"), await pairSalt(code, "w", "a", "b"), await pairSalt("AB10-11XX-Z98M", "v", "a", "b")]) expect(other).not.toEqual(s);
  expect(pairInfo("v", "a", "b")).toBe("ressac-pair/v/a/b");
});
