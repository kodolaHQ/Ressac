import { expect, it } from "vitest";
import { welcomePages } from "../ui/components/welcome-step.svelte";

it("a welcome that joined a Ressac skips import, engine, appearance and tier, keeps the machine's pages, never the join page again", () => {
  expect(welcomePages({ mode: "full", aiAtStart: false, aiOn: false, synced: true })).toEqual([1, 3, 7]);
  expect(welcomePages({ mode: "full", aiAtStart: false, aiOn: true, synced: true })).toEqual([1, 3, 5, 6, 7]);
  expect(welcomePages({ mode: "full", aiAtStart: false, aiOn: true, synced: false })).toEqual([1, 2, 3, 8, 9, 4, 5, 6, 7]);
  expect(welcomePages({ mode: "full", aiAtStart: true, aiOn: true, synced: false })).toEqual([1, 2, 3, 8, 9, 7]);
  expect(welcomePages({ mode: "full", aiAtStart: false, aiOn: false, synced: false })).toEqual([1, 2, 3, 8, 9, 4, 7]);
  expect(welcomePages({ mode: "ai", aiAtStart: false, aiOn: true, synced: true })).toEqual([5, 6]);
  expect(welcomePages({ mode: "full", aiAtStart: false, aiOn: false, synced: false, joining: true })).toEqual([1, 10]);
  expect(welcomePages({ mode: "full", aiAtStart: false, aiOn: false, synced: true, joining: true })).toEqual([1, 3, 7]);
});
