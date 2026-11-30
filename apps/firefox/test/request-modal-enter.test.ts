import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Enter presses the card's [data-main] button: on these cards it must refuse, a grant takes a real click.
it("Enter refuses on the read-tab, address, widget-data and masking cards", () => {
  for (const f of ["RequestModal.svelte", "MaskRequest.svelte"]) {
    // On the whole file: [^>] spans line breaks, so a button written over several lines is checked too (« => » is no tag end).
    const mains = [...readFileSync(new URL(`../ui/components/${f}`, import.meta.url), "utf8").matchAll(/<button(?:=>|[^>])*?data-main(?:=>|[^>])*>/g)].map((m) => m[0]);
    expect(mains.length).toBeGreaterThan(0);
    for (const b of mains) expect(b).toMatch(/onclick=\{(deny|\(\) => answer\("deny"\))\}/);
  }
});
