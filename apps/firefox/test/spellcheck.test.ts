import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES, defaultDictionaries, installSpellcheck, setSpellcheck, spellcheck } from "../chrome/store/spellcheck";

/** Firefox's prefs (user values only) and spellcheck engine, with the built-in en-US dictionary registered. */
function stub(user: Record<string, string> = {}) {
  const prefs = new Map(Object.entries(user));
  const registered = new Map<string, string>([["en-US", DICTIONARIES["en-US"]]]);
  const engine = {
    getDictionaryList: () => [...registered.keys()],
    addDictionary: vi.fn((lang: string, uri: { spec: string }) => void registered.set(lang, uri.spec)),
    removeDictionary: vi.fn((lang: string, uri: { spec: string }) => registered.get(lang) === uri.spec && registered.delete(lang)),
  };
  vi.stubGlobal("Services", {
    prefs: {
      prefHasUserValue: (k: string) => prefs.has(k),
      getCharPref: (k: string, d: string) => prefs.get(k) ?? d,
      setCharPref: (k: string, v: string) => void prefs.set(k, v),
    },
    io: { newURI: (spec: string) => ({ spec }) },
  });
  vi.stubGlobal("Cc", { "@mozilla.org/spellchecker/engine;1": { getService: () => engine } });
  vi.stubGlobal("Ci", { mozISpellCheckingEngine: {} });
  return { prefs, registered, engine };
}

afterEach(() => vi.unstubAllGlobals());

describe("spellcheck languages", () => {
  it("defaults to French and English when French is the Mac's first language, English otherwise", () => {
    expect(defaultDictionaries(["fr-FR", "en-US"])).toEqual(["fr", "en-US"]);
    expect(defaultDictionaries(["fr-CA"])).toEqual(["fr", "en-US"]);
    expect(defaultDictionaries(["fr"])).toEqual(["fr", "en-US"]);
    expect(defaultDictionaries(["en-GB", "fr-FR"])).toEqual(["en-US"]);
    expect(defaultDictionaries(["fy-NL"])).toEqual(["en-US"]);
    expect(defaultDictionaries([])).toEqual(["en-US"]);
  });

  it("at the first launch, writes the default and registers French", () => {
    const { prefs, registered } = stub();
    installSpellcheck(["fr-FR"]);
    expect(prefs.get("ressac.spellcheck.dictionaries")).toBe("fr,en-US");
    expect(prefs.get("spellchecker.dictionary")).toBe("fr,en-US");
    expect([...registered.keys()].sort()).toEqual(["en-US", "fr"]);
    expect(registered.get("fr")).toBe("chrome://browser/content/ressac/dictionaries/fr.aff");
    expect(spellcheck()).toEqual(["fr", "en-US"]);
  });

  it("keeps a language chosen in a field's right-click menu (the same Firefox pref)", () => {
    const { prefs, registered } = stub({ "spellchecker.dictionary": "en-US," });
    installSpellcheck(["fr-FR"]);
    expect(prefs.get("spellchecker.dictionary")).toBe("en-US,");
    expect([...registered.keys()].sort()).toEqual(["en-US", "fr"]);
    // Réglages shows what a field without `lang` uses, not French it does not use.
    expect(spellcheck()).toEqual(["en-US"]);
  });

  it("follows the saved choice at later launches, whatever the Mac's language", () => {
    const { prefs, registered } = stub({ "ressac.spellcheck.dictionaries": "en-US", "spellchecker.dictionary": "en-US" });
    installSpellcheck(["fr-FR"]);
    expect(prefs.get("spellchecker.dictionary")).toBe("en-US");
    expect([...registered.keys()]).toEqual(["en-US"]);
  });

  it("Réglages writes both prefs and adds or removes the dictionaries, live", () => {
    const { prefs, registered } = stub();
    installSpellcheck(["en-US"]);
    expect(spellcheck()).toEqual(["en-US"]);
    setSpellcheck(["en-US", "fr"]);
    expect(prefs.get("ressac.spellcheck.dictionaries")).toBe("fr,en-US");
    expect(prefs.get("spellchecker.dictionary")).toBe("fr,en-US");
    expect([...registered.keys()].sort()).toEqual(["en-US", "fr"]);
    setSpellcheck(["fr"]);
    expect(prefs.get("spellchecker.dictionary")).toBe("fr");
    expect([...registered.keys()]).toEqual(["fr"]);
    // None checked: no dictionary at all, so no field is checked (an empty Firefox pref alone falls back to one).
    setSpellcheck([]);
    expect(prefs.get("ressac.spellcheck.dictionaries")).toBe("");
    expect(spellcheck()).toEqual([]);
    expect(registered.size).toBe(0);
    installSpellcheck(["fr-FR"]);
    expect(registered.size).toBe(0);
  });

  it("ignores what is not one of its dictionaries", () => {
    const { prefs } = stub();
    setSpellcheck(["de", "fr", 3, "fr"] as any);
    expect(prefs.get("ressac.spellcheck.dictionaries")).toBe("fr");
    setSpellcheck("fr" as any);
    expect(prefs.get("ressac.spellcheck.dictionaries")).toBe("");
  });

  it("does not add again a dictionary already there", () => {
    const { engine } = stub({ "ressac.spellcheck.dictionaries": "en-US" });
    installSpellcheck([]);
    expect(engine.addDictionary).not.toHaveBeenCalled();
    expect(engine.removeDictionary).not.toHaveBeenCalled();
  });
});
