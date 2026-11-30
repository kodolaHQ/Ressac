// What the user typed in a page's fields (design § 5.2, ruling R14), kept apart from the actor so it is testable.
// Imported by typed-actor.ts only among the actors (a module shared by two actor entries would become a chunk the jar does
// not ship); form-capture.ts, in the store bundle, is built apart.

const MAX_VALUES = 64;
const MAX_LENGTH = 300;
const MAX_ID = 200;

/** A typed value and the field it was typed in (Firefox's form autofill element id). */
export type Typed = [id: string, value: string];

/**
 * [id, value] string pairs only, the value trimmed, deduplicated, at most MAX_VALUES, values of MAX_LENGTH chars and ids of
 * MAX_ID: what a content process sends is bounded.
 */
export function bounded(v: unknown): Typed[] {
  if (!Array.isArray(v)) return [];
  const out = new Map<string, Typed>();
  for (const p of v) {
    if (!Array.isArray(p) || typeof p[0] !== "string" || typeof p[1] !== "string") continue;
    const [id, value] = [p[0], p[1].trim()];
    if (id && id.length <= MAX_ID && value && value.length <= MAX_LENGTH) out.set(`${id}\n${value}`, [id, value]);
    if (out.size >= MAX_VALUES) break;
  }
  return [...out.values()];
}

/**
 * The record with only the values typed in a field of their own kind (`kindOf`: an element id's field name, as
 * Firefox's section read it): a value a script copied into a field of another kind is left out there.
 */
export function typedRecord(record: Record<string, string>, typed: readonly Typed[], kindOf: (id: string) => string | undefined): Record<string, string> {
  const bound = new Set(typed.map(([id, v]) => `${kindOf(id)}\n${v}`));
  return Object.fromEntries(Object.entries(record).filter(([k, v]) => bound.has(`${k}\n${v.trim()}`)));
}

/**
 * A field counts as typed when its input follows a trusted keydown, paste or drop on that same field (consumed by that
 * input, dropped at its keyup or when the field loses focus), or is a trusted composition: a script's change, execCommand and
 * Firefox's autofill never qualify. A value counts only while the field still holds it.
 */
export function typedFields<E extends { value: string }>() {
  const armed = new Set<E>();
  const typed = new Map<E, string>();
  return {
    /** A trusted keydown, paste or drop on `el`. */
    arm(el: E, trusted: boolean): void {
      if (trusted) armed.add(el);
    },
    /** A keyup or focusout on `el`: a key that typed nothing (Tab, Enter) leaves no arm for a later script. */
    disarm(el: E): void {
      armed.delete(el);
    },
    input(el: E, trusted: boolean, kind: unknown): void {
      const was = armed.delete(el);
      const k = typeof kind === "string" ? kind : "";
      // A composition (a dead key, the accent menu, an IME) is the keyboard's even when no key comes just before: its input
      // can follow the key's keyup, or a click in the accent menu. No page or autofill makes a trusted one.
      // Not an autofill's or autocomplete's replacement, even right after a key.
      if (trusted && /^(insert|delete)/.test(k) && k !== "insertReplacementText" && (was || k.includes("Composition"))) typed.set(el, el.value);
      // A replacement (autofill, a spelling fix) is not typed; the field's old value no longer matches unless typed again.
      else if (!(trusted && k === "insertReplacementText")) typed.delete(el);
    },
    /** The values still in their fields, with each field's `idOf`, bounded; then forgotten, so a form detected again is not offered again. */
    take(idOf: (el: E) => string): Typed[] {
      const out = bounded([...typed].filter(([el, v]) => el.value === v).map(([el, v]) => [idOf(el), v]));
      typed.clear();
      return out;
    },
    clear(): void {
      armed.clear();
      typed.clear();
    },
  };
}
