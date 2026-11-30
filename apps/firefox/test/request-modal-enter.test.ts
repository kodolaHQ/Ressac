import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Enter presses the card's [data-main] button: on these cards it must refuse, a grant takes a real click.
it("Enter refuses on the read-tab, address, widget-data and masking cards", () => {
  for (const f of ["RequestModal.svelte", "MaskRequest.svelte"]) {
    const mains = readFileSync(new URL(`../ui/components/${f}`, import.meta.url), "utf8").split("\n").filter((l) => /<button[^>]*data-main/.test(l));
    expect(mains.length).toBeGreaterThan(0);
    for (const l of mains) expect(l).toMatch(/onclick=\{(deny|\(\) => answer\("deny"\))\}/);
  }
});
