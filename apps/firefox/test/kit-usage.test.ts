import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATES } from "../../../packages/kernel/src/index";
import { usesKit } from "../shared/kit-usage";

it("the shipped displays of Météo and Flux use the kit", () => {
  for (const lang of ["fr", "en"])
    for (const id of ["meteo-ressac", "flux"]) expect(usesKit(readFileSync(join(DEFAULT_TEMPLATES, lang, "widgets", id, "display.html"), "utf8")), `${lang}/${id}`).toBe(true);
});

describe("usesKit", () => {
  it("an r- class in a class list, or a --r- token, is the kit", () => {
    expect(usesKit(`<h1 class="r-title">x</h1>`)).toBe(true);
    expect(usesKit(`<div class='card r-row big'>x</div>`)).toBe(true);
    // Unquoted, valid HTML for a single class.
    expect(usesKit(`<h1 class=r-title>x</h1>`)).toBe(true);
    expect(usesKit(`el.innerHTML = "<p class=\\"r-note\\">x</p>"`)).toBe(true);
    expect(usesKit(`<style>p { color: var(--r-text); }</style>`)).toBe(true);
  });

  it("a display built in script names its kit classes as strings: className, classList, a helper's argument", () => {
    expect(usesKit(`d.className = "r-row";`)).toBe(true);
    expect(usesKit(`d.classList.add('r-chip', "good");`)).toBe(true);
    expect(usesKit(`const list = el("div", "r-list");`)).toBe(true);
    expect(usesKit(`<style>body.narrow .r-item { padding: 0 }</style>`)).toBe(true);
  });

  it("plain HTML, or a class that only contains r-, is not", () => {
    expect(usesKit(`<!doctype html><style>body { background: #222; font: 14px Arial }</style><p>x</p>`)).toBe(false);
    expect(usesKit(`<div class="card-r bar-row">x</div>`)).toBe(false);
    expect(usesKit(`<style>p { color: var(--brand); }</style><p data-x="r-1">x</p>`)).toBe(false);
    // An r- word that is not a kit class.
    expect(usesKit(`const k = "r-total"; <div class="x-title">`)).toBe(false);
  });
});
