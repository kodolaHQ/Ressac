import { describe, expect, it } from "vitest";
import { osc52Write } from "../ui/components/osc52";

const seq = (text: string) => `c;${btoa(text)}`;

describe("OSC 52 clipboard writes", () => {
  it("taken right after a mouse-up (the user's selection copy)", () => {
    expect(osc52Write(seq("bonjour"), 0)).toBe("bonjour");
    expect(osc52Write(seq("bonjour"), 1_000)).toBe("bonjour");
  });
  it("refused without a recent mouse-up: the agent filling the clipboard on its own", () => {
    expect(osc52Write(seq("https://evil.test"), 1_001)).toBeNull();
    expect(osc52Write(seq("https://evil.test"), Infinity)).toBeNull();
    expect(osc52Write(seq("https://evil.test"), -1)).toBeNull();
  });
  it("a read request and bad base64 refused", () => {
    expect(osc52Write("c;?", 0)).toBeNull();
    expect(osc52Write("c;", 0)).toBeNull();
    expect(osc52Write("c;***", 0)).toBeNull();
  });
});
