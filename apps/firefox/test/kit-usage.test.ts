import { describe, expect, it } from "vitest";
import { usesKit } from "../shared/kit-usage";

describe("usesKit", () => {
  it("an r- class in a class list, or a --r- token, is the kit", () => {
    expect(usesKit(`<h1 class="r-title">x</h1>`)).toBe(true);
    expect(usesKit(`<div class='card r-row big'>x</div>`)).toBe(true);
    expect(usesKit(`el.innerHTML = "<p class=\\"r-note\\">x</p>"`)).toBe(true);
    expect(usesKit(`<style>p { color: var(--r-text); }</style>`)).toBe(true);
  });

  it("plain HTML, or a class that only contains r-, is not", () => {
    expect(usesKit(`<!doctype html><style>body { background: #222; font: 14px Arial }</style><p>x</p>`)).toBe(false);
    expect(usesKit(`<div class="card-r bar-row">x</div>`)).toBe(false);
    expect(usesKit(`<style>p { color: var(--brand); }</style><p data-x="r-1">x</p>`)).toBe(false);
  });
});
