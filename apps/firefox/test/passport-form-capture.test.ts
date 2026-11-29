import { describe, expect, it } from "vitest";
import { doneText, suggestion } from "../chrome/passport/form-capture";
import { parseAddress } from "../../../packages/kernel/src/mask/passport-fields";
import type { Draft } from "../chrome/passport/import-choice";
import { bounded, typedFields, typedRecord } from "../chrome/passport/typed-fields";

const record = { "given-name": "Camille", "family-name": "Aubrac", "street-address": "14 rue des Tanneurs", "postal-code": "69001", "address-level2": "Lyon", tel: "06 12 34 56 78", email: "camille@example.fr", country: "FR" };
const all = new Set(Object.values(record));
const ctx = { agentReached: false as boolean | undefined, privateSpace: false, https: true, siteApp: false, passportReadable: true, suggest: true, siteMuted: false, known: (_d: Draft) => false };

describe("suggestion", () => {
  it("only typed values are proposed", () => {
    const d = suggestion({ ...record, email: " camille@example.fr " }, new Set(["Camille", "Aubrac", "camille@example.fr"]), ctx);
    expect(d).toEqual([
      { field: "nom", value: { given: "Camille", family: "Aubrac" } },
      { field: "email", value: { text: "camille@example.fr" } },
    ]);
    expect(suggestion(record, new Set(), ctx)).toBeNull();
    // A value the page filled (not typed) is left out even when its neighbours were typed.
    expect(suggestion({ ...record, email: "piege@example.fr" }, new Set(["camille@example.fr"]), ctx)).toBeNull();
  });

  it("« Nom » read as a full name: the first name is cut off only as a whole word", () => {
    const nameOf = (given: string, name: string) => suggestion({ "given-name": given, name }, new Set([given, name]), ctx)?.[0]?.value;
    expect(nameOf("Jean", "Jeanneau")).toEqual({ given: "Jean", family: "Jeanneau" });
    expect(nameOf("Martin", "Martineau")).toEqual({ given: "Martin", family: "Martineau" });
    expect(nameOf("Jean", "Jean Jeanneau")).toEqual({ given: "Jean", family: "Jeanneau" });
  });

  it("a French form as Firefox reads it (labels only): « Nom » as name, « Adresse » as address-line1, still offered whole", () => {
    // Measured on Firefox 161 (e2e passport-suggest): Prénom → given-name, Nom → name, one « Adresse » field → address-line1.
    const fr = { "given-name": "Camille", name: "Aubrac", "address-line1": "14 rue des Tanneurs", "postal-code": "69001", "address-level2": "Lyon", tel: "06 12 34 56 78", email: "camille@example.fr" };
    expect(suggestion(fr, new Set(Object.values(fr)), ctx)).toEqual([
      { field: "nom", value: { given: "Camille", family: "Aubrac" } },
      { field: "adresse", value: { text: "14 rue des Tanneurs\n69001 Lyon" } },
      { field: "tel", value: { text: "06 12 34 56 78" } },
      { field: "email", value: { text: "camille@example.fr" } },
    ]);
    // A street over two lines is joined; a full name already holding the first name is not doubled.
    const two = { "given-name": "Camille", name: "Camille Aubrac", "address-line1": "14 rue des Tanneurs", "address-line2": "Bâtiment B", "postal-code": "69001", "address-level2": "Lyon" };
    expect(suggestion(two, new Set(Object.values(two)), ctx)).toEqual([
      { field: "nom", value: { given: "Camille", family: "Aubrac" } },
      { field: "adresse", value: { text: "14 rue des Tanneurs Bâtiment B\n69001 Lyon" } },
    ]);
  });

  it("a name with one part not typed (the page rewrote it) is not offered at all, never half", () => {
    const d = suggestion({ ...record, "given-name": "Lucie" }, new Set(Object.values(record)), ctx);
    expect(d?.map((x) => x.field)).toEqual(["adresse", "tel", "email"]);
  });

  it("an agent-reached or unknown tab gets nothing", () => {
    expect(suggestion(record, all, { ...ctx, agentReached: true })).toBeNull();
    expect(suggestion(record, all, { ...ctx, agentReached: undefined })).toBeNull();
  });

  it("private, http, site app, unreadable passport, muted, off → nothing", () => {
    for (const k of [{ privateSpace: true }, { https: false }, { siteApp: true }, { passportReadable: false }, { siteMuted: true }, { suggest: false }]) expect(suggestion(record, all, { ...ctx, ...k })).toBeNull();
    expect(suggestion(record, all, ctx)).not.toBeNull();
  });

  it("all known → nothing", () => {
    expect(suggestion(record, all, { ...ctx, known: () => true })).toBeNull();
    const d = suggestion(record, all, { ...ctx, known: (x) => x.field !== "tel" });
    expect(d).toEqual([{ field: "tel", value: { text: "06 12 34 56 78" } }]);
  });

  it("name and address split into drafts", () => {
    const d = suggestion({ name: "Camille AUBRAC", "street-address": "14 rue des Tanneurs", "postal-code": "69001", "address-level2": "Lyon" }, new Set(["Camille AUBRAC", "14 rue des Tanneurs", "69001", "Lyon"]), ctx)!;
    expect(d[0]).toEqual({ field: "nom", value: { given: "Camille", family: "AUBRAC" } });
    expect(d[1]!.field).toBe("adresse");
    const text = (d[1]!.value as { text: string }).text;
    expect(parseAddress(text)).toEqual({ street: "14 rue des Tanneurs", postcode: "69001", city: "Lyon" });
    // A street without its town is no address.
    expect(suggestion({ "street-address": "14 rue des Tanneurs" }, new Set(["14 rue des Tanneurs"]), ctx)).toBeNull();
  });
});

describe("suggestion validation", () => {
  it("a value the passport refuses is not on the bar", () => {
    const d = suggestion({ ...record, tel: "12", email: "pas-un-mail" }, new Set([...all, "12", "pas-un-mail"]), ctx)!;
    expect(d.map((x) => x.field)).toEqual(["nom", "adresse"]);
    expect(suggestion({ email: "pas-un-mail" }, new Set(["pas-un-mail"]), ctx)).toBeNull();
  });

  it("the done notice never hides what was not added", () => {
    const l = (id: string, a?: Record<string, string | number>) => `${id}${a ? `:${a.n}` : ""}`;
    expect(doneText({ ok: true, added: 1, variants: 0, full: 0, invalid: 0 }, l)).toBe("settings-passport-import-done:1");
    expect(doneText({ ok: true, added: 1, variants: 0, full: 0, invalid: 2 }, l)).toBe("settings-passport-import-done:1 settings-passport-import-invalid:2");
    expect(doneText({ ok: true, added: 0, variants: 0, full: 0, invalid: 1 }, l)).toBe("settings-passport-import-invalid:1");
    expect(doneText({ ok: true, added: 0, variants: 0, full: 0, invalid: 0 }, l)).toBe("settings-passport-import-nothing");
    expect(doneText({ ok: false, error: "write" }, l)).toBe("settings-passport-import-error");
  });
});

describe("typedRecord", () => {
  const kinds: Record<string, string> = { a: "tel", b: "street-address", c: "email" };
  const kindOf = (id: string) => kinds[id];

  it("a value counts only in a field of the kind it was typed in: a script's copy into another kind is left out", () => {
    // Typed in the phone field; the page copied it into the street field too.
    const rec = { tel: "06 12 34 56 78", "street-address": "06 12 34 56 78", email: " camille@example.fr " };
    expect(typedRecord(rec, [["a", "06 12 34 56 78"], ["c", "camille@example.fr"]], kindOf)).toEqual({ tel: "06 12 34 56 78", email: " camille@example.fr " });
    // Moved there (the phone field rewritten): typed in a phone field, so not offered as a street.
    expect(typedRecord({ "street-address": "06 12 34 56 78" }, [["a", "06 12 34 56 78"]], kindOf)).toEqual({});
    // An unknown field (not in the submitted sections) binds nothing.
    expect(typedRecord({ tel: "06 12 34 56 78" }, [["z", "06 12 34 56 78"]], kindOf)).toEqual({});
  });

  it("a content process's list is bounded: pairs of strings only, trimmed, deduplicated", () => {
    expect(bounded([["a", " x "], ["a", "x"], ["b", ""], ["", "y"], ["c", 3], "x", ["d", "z".repeat(301)], ["i".repeat(201), "v"]])).toEqual([["a", "x"]]);
    expect(bounded("x")).toEqual([]);
    expect(bounded(Array.from({ length: 100 }, (_, i) => ["a", `v${i}`]))).toHaveLength(64);
  });
});

describe("typedFields", () => {
  const field = (value = "") => ({ value });
  const vals = (t: ReturnType<typeof typedFields<{ value: string }>>) => t.take(() => "id").map(([, v]) => v);

  it("each value comes with its own field's id", () => {
    const t = typedFields<{ value: string; id: string }>(), a = { value: "", id: "A" }, b = { value: "", id: "B" };
    for (const [el, v] of [[a, "Lyon"], [b, "69001"]] as const) {
      t.arm(el, true);
      el.value = v;
      t.input(el, true, "insertText");
    }
    expect(t.take((el) => el.id)).toEqual([["A", "Lyon"], ["B", "69001"]]);
  });

  it("a keydown then its input counts", () => {
    const t = typedFields<{ value: string }>(), el = field();
    t.arm(el, true);
    el.value = "Camille";
    t.input(el, true, "insertText");
    expect(vals(t)).toEqual(["Camille"]);
    // Read once: a form detected again offers nothing more.
    expect(vals(t)).toEqual([]);
  });

  it("a paste or a drop arms too, a keydown arms one input only", () => {
    const t = typedFields<{ value: string }>(), a = field(), b = field();
    t.arm(a, true);
    a.value = "14 rue des Tanneurs";
    t.input(a, true, "insertFromPaste");
    t.arm(b, true);
    b.value = "Lyon";
    t.input(b, true, "insertFromDrop");
    expect(vals(t)).toEqual(["14 rue des Tanneurs", "Lyon"]);
    t.arm(a, true);
    a.value = "x";
    t.input(a, true, "insertText");
    a.value = "xy";
    t.input(a, true, "insertText");
    expect(vals(t)).toEqual([]);
  });

  it("an input alone, an execCommand, an autofill or an untrusted key never counts", () => {
    const t = typedFields<{ value: string }>(), el = field("Piège");
    t.input(el, true, "insertText"); // execCommand("insertText") by the page: trusted, no keydown
    t.arm(el, false);
    t.input(el, true, "insertText");
    t.arm(el, true);
    t.input(el, true, "insertReplacementText"); // Firefox's autofill after a key in its dropdown
    t.arm(el, true);
    t.input(el, false, "insertText");
    t.arm(el, true);
    t.input(el, true, undefined); // a plain Event("input") from privileged code (fill_field)
    expect(vals(t)).toEqual([]);
  });

  it("a dead key, the accent menu or an IME (a composition) keeps the field typed, even when no key comes just before", () => {
    const t = typedFields<{ value: string }>(), el = field();
    t.arm(el, true);
    el.value = "Fran";
    t.input(el, true, "insertText");
    // ^ then e: the dead key's composition, its input after the key's keyup.
    t.disarm(el);
    el.value = "Fran^";
    t.input(el, true, "insertCompositionText");
    el.value = "Franê";
    t.input(el, true, "insertCompositionText");
    expect(vals(t)).toEqual(["Franê"]);
    // The long-press menu: an accent picked with the mouse, no keydown at all.
    const b = field();
    t.arm(b, true);
    b.value = "Leo";
    t.input(b, true, "insertText");
    t.disarm(b);
    b.value = "Léo";
    t.input(b, true, "insertCompositionText");
    expect(vals(t)).toEqual(["Léo"]);
  });

  it("a replacement (autofill, a spelling fix) never counts, and a page's composition-looking event neither", () => {
    const t = typedFields<{ value: string }>(), el = field();
    t.arm(el, true);
    el.value = "Lyonn";
    t.input(el, true, "insertText");
    el.value = "Lyon";
    t.input(el, true, "insertReplacementText");
    expect(vals(t)).toEqual([]);
    const s = field();
    s.value = "Piège";
    t.input(s, false, "insertCompositionText");
    expect(vals(t)).toEqual([]);
  });

  it("keydown, focusout, then input does not count", () => {
    const t = typedFields<{ value: string }>(), el = field();
    t.arm(el, true); // Tab: its keydown lands on the field being left
    t.disarm(el);
    el.value = "Piège";
    t.input(el, true, "insertText"); // the page's execCommand later
    expect(vals(t)).toEqual([]);
  });

  it("keydown, keyup, then input does not count", () => {
    const t = typedFields<{ value: string }>(), el = field();
    t.arm(el, true); // Enter: its keydown runs the submit
    t.disarm(el);
    el.value = "Piège";
    t.input(el, true, "insertText");
    expect(vals(t)).toEqual([]);
  });

  it("keydown, input, keyup counts", () => {
    const t = typedFields<{ value: string }>(), el = field();
    t.arm(el, true);
    el.value = "C";
    t.input(el, true, "insertCompositionText");
    t.disarm(el);
    expect(vals(t)).toEqual(["C"]);
  });

  it("a later change removes the value", () => {
    const t = typedFields<{ value: string }>(), a = field(), b = field();
    for (const el of [a, b]) {
      t.arm(el, true);
      el.value = "Camille";
      t.input(el, true, "insertText");
    }
    a.value = "Autre"; // a script, without any event
    t.input(b, false, "insertText"); // an untrusted input
    expect(vals(t)).toEqual([]);
  });
});
