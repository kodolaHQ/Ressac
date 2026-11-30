/** How long after a mouse-up in the terminal an OSC 52 write is taken as the user's own selection copy. */
export const OSC52_WINDOW_MS = 1_000;

/** A release that ends a selection: a drag of a few pixels, or a double or triple click. A plain click does not. */
export function selectionRelease(down: { x: number; y: number }, up: { x: number; y: number; detail: number }): boolean {
  return up.detail >= 2 || Math.hypot(up.x - down.x, up.y - down.y) >= 4;
}

/**
 * The text an OSC 52 sequence asks to put on the clipboard, or null when refused: a read request ("?"), bad base64,
 * or no mouse-up in the terminal within the last second. Claude Code copies a mouse selection this way; the agent
 * writing to the clipboard on its own (no mouse) is refused.
 */
export function osc52Write(data: string, msSinceMouseUp: number): string | null {
  if (!(msSinceMouseUp >= 0 && msSinceMouseUp <= OSC52_WINDOW_MS)) return null;
  const b64 = data.slice(data.indexOf(";") + 1);
  if (!b64 || b64 === "?") return null;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}
