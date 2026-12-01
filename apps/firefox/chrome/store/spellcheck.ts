// Réglages › Général › « Correction orthographique »: which dictionaries Firefox's spellchecker has.

/** Ressac's dictionaries, in the order Firefox tries them. French is ours (jar.inc.mn), en-US is Firefox's built-in. */
export const DICTIONARIES = {
  fr: "chrome://browser/content/ressac/dictionaries/fr.aff",
  "en-US": "resource://gre/dictionaries/en-US.aff",
} as const;
export type Dictionary = keyof typeof DICTIONARIES;

/** The checked languages. Unset until the first launch with this setting writes the default. */
const CHOSEN = "ressac.spellcheck.dictionaries";
/** Firefox's own: the languages a field without a `lang` is checked in. A field's right-click › Langues writes it too. */
const FIREFOX = "spellchecker.dictionary";

const ordered = (list: readonly unknown[]): Dictionary[] => (Object.keys(DICTIONARIES) as Dictionary[]).filter((d) => list.includes(d));

/** French first among the Mac's languages: French and English; otherwise English. */
export function defaultDictionaries(macLanguages: readonly string[]): Dictionary[] {
  return macLanguages[0]?.split(/[-_]/)[0]?.toLowerCase() === "fr" ? ["fr", "en-US"] : ["en-US"];
}

/** The registered dictionaries (Réglages' choice). */
const chosen = (): Dictionary[] => ordered(Services.prefs.getCharPref(CHOSEN, "").split(","));

/** What Réglages shows ticked: the registered ones a field without `lang` uses (right-click › Langues may have narrowed it). */
export const spellcheck = (): Dictionary[] => {
  const used = Services.prefs.getCharPref(FIREFOX, "").split(",");
  return chosen().filter((d) => used.includes(d));
};

/**
 * A dictionary unchecked is removed, not only left out of Firefox's pref: a page that declares its language (Gmail's
 * `lang="fr"`) gets that language's dictionary whatever the pref, and an empty pref falls back to any dictionary.
 */
function register(list: readonly Dictionary[]): void {
  const engine = Cc["@mozilla.org/spellchecker/engine;1"].getService(Ci.mozISpellCheckingEngine);
  const there: string[] = engine.getDictionaryList();
  for (const [lang, url] of Object.entries(DICTIONARIES)) {
    const on = list.includes(lang as Dictionary);
    if (on && !there.includes(lang)) engine.addDictionary(lang, Services.io.newURI(url));
    else if (!on && there.includes(lang)) engine.removeDictionary(lang, Services.io.newURI(url));
  }
}

/** At each launch: the first one writes the default from the Mac's languages, then the checked dictionaries are registered. */
export function installSpellcheck(macLanguages: readonly string[]): void {
  if (!Services.prefs.prefHasUserValue(CHOSEN)) {
    const list = defaultDictionaries(macLanguages).join(",");
    Services.prefs.setCharPref(CHOSEN, list);
    // Already set: a language picked in a field's right-click menu, kept.
    if (!Services.prefs.prefHasUserValue(FIREFOX)) Services.prefs.setCharPref(FIREFOX, list);
  }
  register(chosen());
}

export function setSpellcheck(list: readonly Dictionary[]): void {
  const kept = ordered(Array.isArray(list) ? list : []);
  Services.prefs.setCharPref(CHOSEN, kept.join(","));
  Services.prefs.setCharPref(FIREFOX, kept.join(","));
  register(kept);
}
