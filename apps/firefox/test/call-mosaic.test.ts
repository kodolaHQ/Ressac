import { expect, test } from "vitest";
import { mosaic } from "../shared/call-mosaic";

const same = (n: number) => mosaic(Array(n).fill(100));

test("videos of close sizes share the window: one column up to 2, two up to 6, three up to 9", () => {
  expect([1, 2, 3, 4, 5, 6, 7, 9].map((n) => [same(n).columns, same(n).rows.length])).toEqual([
    [1, 1],
    [1, 2],
    [2, 2],
    [2, 2],
    [2, 3],
    [2, 3],
    [3, 3],
    [3, 3],
  ]);
  expect(same(4)).toMatchObject({ shown: 4, featured: false, width: 32, height: 18 });
  // The user's own small view next to equal tiles is one more tile.
  expect(mosaic([100, 100, 20])).toMatchObject({ shown: 3, featured: false });
});

test("no more than 9 videos", () => {
  expect(same(30).shown).toBe(9);
});

test("a far larger video (a shared screen, the speaker) is featured, over a strip of at most 4", () => {
  expect(mosaic([900, 100])).toMatchObject({ shown: 2, featured: true, columns: 1, rows: [4, 1] });
  expect(mosaic([900, 100, 100, 100, 100, 100, 100])).toMatchObject({ shown: 5, featured: true, columns: 4 });
});
