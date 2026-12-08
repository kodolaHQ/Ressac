import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

export type Rect = { x: number; y: number; width: number; height: number };

/** Up to this many changed pixels is noise (a caret, a subpixel of text), not a change of the screen. */
const NOISE = 50;

/** Two PNG screenshots compared pixel by pixel, the `masks` (parts that change on their own) left out. `diff` is a PNG. */
export function compare(a: Buffer, b: Buffer, masks: Rect[], tolerance = 0.1): { same: boolean; changedPixels: number; diff: Buffer } {
  const [ia, ib] = [PNG.sync.read(a), PNG.sync.read(b)];
  const { width, height } = ia;
  if (ib.width !== width || ib.height !== height) return { same: false, changedPixels: Math.max(width * height, ib.width * ib.height), diff: b };
  const ignoreMask = new Uint8Array(width * height);
  for (const r of masks)
    for (let y = Math.max(0, r.y); y < Math.min(height, r.y + r.height); y++) ignoreMask.fill(1, y * width + Math.max(0, r.x), y * width + Math.min(width, r.x + r.width));
  const out = new PNG({ width, height });
  const changedPixels = pixelmatch(ia.data, ib.data, out.data, width, height, { threshold: tolerance, ignoreMask });
  return { same: changedPixels <= NOISE, changedPixels, diff: PNG.sync.write(out) };
}
