import { describe, expect, it } from "vitest";
import { kitStyle } from "../chrome/window/widget-kit";

const kit = kitStyle({ display: "AAAA", body: "BBBB" });
const TOKENS = ["text", "muted", "faint", "line", "soft-line", "surface", "good", "fair", "warn", "bad", "rain", "accent", "display", "body"];
const CLASSES = ["title", "sub", "label", "figures", "fig", "cols", "section", "rows", "row", "note", "chip", "verdict", "lead", "list", "item", "foot", "button"];

describe("the style kit", () => {
  it("the kit defines every token and class", () => {
    for (const t of TOKENS) expect(kit).toContain(`--r-${t}:`);
    for (const c of CLASSES) expect(kit).toMatch(new RegExp(`\\.r-${c}[\\s.:{,]`));
    for (const tone of ["good", "fair", "warn", "bad"]) expect(kit).toContain(`.r-chip.${tone}`);
    expect(kit.startsWith("<style data-ressac-kit>")).toBe(true);
    expect(kit.endsWith("</style>")).toBe(true);
  });

  it("fonts are data URIs only", () => {
    const urls = kit.match(/url\([^)]*/g) ?? [];
    expect(urls).toHaveLength(2);
    for (const u of urls) expect(u.startsWith('url("data:font/woff2;base64,')).toBe(true);
    // Unreadable fonts: no @font-face at all, never another source.
    expect(kitStyle({ display: "", body: "" })).not.toContain("url(");
  });

  it("no element selector but body", () => {
    const css = kit.replace(/^<style[^>]*>|<\/style>$/g, "").replace(/@font-face\s*{[^}]*}/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    // Every rule's selector, @media wrappers and comments unwrapped; a button reset is scoped by its r- class.
    const selectors = [...css.matchAll(/([^{}]+){[^{}]*}/g)].flatMap((m) => m[1]!.replace(/@media[^{]*{/g, "").split(",")).map((s) => s.trim());
    expect(selectors.length).toBeGreaterThan(20);
    for (const s of selectors) expect(s, s).toMatch(/^((button)?\.r-[a-z-]+|:root|body)(?=$|[\s.:])/);
    for (const s of selectors) expect(s, s).not.toMatch(/^(div|p|a|h1|ul|li|span)\b/);
  });
});
