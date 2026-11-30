import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { visibilityRule } from "../../core/hide/text-map";

const block = (file: string) => {
  const s = readFileSync(new URL(file, import.meta.url), "utf8");
  return s.slice(s.indexOf("// <visibility-rule>"), s.indexOf("// </visibility-rule>")).replace(/^export /gm, "");
};

test("the marks and the agent's read hold the same visibility rule, line for line", () => {
  const ours = block("../../core/hide/text-map.ts");
  expect(ours).toContain("const stealthy");
  expect(block("../../chrome/agent/page-actor.ts")).toBe(ours);
});

type Fake = { cs: Record<string, string>; parentElement: Fake | null; rect?: { width: number; height: number; right: number; bottom: number; left: number } };
const BASE = { color: "rgb(0, 0, 0)", backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "none", backgroundClip: "border-box", opacity: "1", fontSize: "16px", clip: "auto", clipPath: "none", display: "inline", overflow: "visible", colorScheme: "normal" };
const view = { scrollY: 0, getComputedStyle: (e: Fake) => ({ ...BASE, ...e.cs }) };
const doc: any = { defaultView: view, documentElement: { cs: {} }, querySelector: () => null };
const el = (cs: Record<string, string>, parentElement: Fake | null = null): any => ({
  cs,
  parentElement,
  ownerDocument: doc,
  getRootNode: () => doc,
  getBoundingClientRect: () => ({ width: 100, height: 20, right: 100, bottom: 20, left: 0 }),
});
const style = (e: Fake) => view.getComputedStyle(e) as any;

test("unseen: transparent text or text the colour of its background, never gradient text", () => {
  const { unseen } = visibilityRule(doc);
  const page = el({ backgroundColor: "rgb(250, 250, 250)" });
  for (const [cs, out] of [
    [{}, false],
    [{ color: "rgba(0, 0, 0, 0.05)" }, true],
    [{ color: "rgba(0, 0, 0, 0)", backgroundClip: "text" }, false],
    [{ color: "rgb(245, 248, 250)" }, true],
  ] as const) {
    const e = el(cs, page);
    expect([cs, unseen(e, style(e))]).toEqual([cs, out]);
  }
  // No background anywhere: the page's white canvas.
  const white = el({ color: "rgb(255, 255, 255)" });
  expect(unseen(white, style(white))).toBe(true);
});

test("stealthy: faded, tiny, clipped or collapsed boxes", () => {
  const { stealthy } = visibilityRule(doc);
  for (const [cs, out] of [
    [{}, false],
    [{ opacity: "0.01" }, true],
    [{ fontSize: "2px" }, true],
    [{ clip: "rect(0px, 0px, 0px, 0px)" }, true],
    [{ clipPath: "inset(50%)" }, true],
  ] as const) {
    const e = el(cs);
    expect([cs, stealthy(e, style(e))]).toEqual([cs, out]);
  }
  const collapsed = { ...el({ display: "block", overflow: "hidden" }), getBoundingClientRect: () => ({ width: 1, height: 1, right: 1, bottom: 1, left: 0 }) };
  expect(stealthy(collapsed, style(collapsed))).toBe(true);
});
