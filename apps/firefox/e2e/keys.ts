/**
 * The e2e tests write keys as on macOS (⌘ is "Meta", ⌃ is "Control"). On a PC (Linux, Windows) they are pressed as the
 * app expects there (shared/shortcuts.ts, chrome/window/keys.ts): ⌘ becomes Ctrl; ⌃Tab stays Ctrl+Tab; ⌃1–9 (spaces)
 * becomes Alt+1–9; any other ⌃ combo, the second modifier, becomes Super ("Meta").
 */
const MAC = process.platform === "darwin";

/** `keys` (modifiers first, the key last) as pressed on this system. */
export function platformKeys(keys: string[]): string[] {
  if (MAC) return keys;
  const key = keys.at(-1)!;
  const second = key === "Tab" ? "Control" : /^[0-9]$/.test(key) ? "Alt" : "Meta";
  return keys.map((k, i) => (i === keys.length - 1 ? k : k === "Meta" ? "Control" : k === "Control" ? second : k));
}

/**
 * A modifier held alone (keyDown "Control" around Tab presses, "Meta" around a click): ⌘ is Ctrl on a PC, and the ⌃ held
 * in the tests goes with Tab, so stays Ctrl.
 */
export const platformModifier = (key: string): string => (!MAC && key === "Meta" ? "Control" : key);
