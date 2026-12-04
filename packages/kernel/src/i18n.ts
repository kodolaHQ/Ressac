import { FluentBundle, FluentResource } from "@fluent/bundle";
import { KERNEL_SOURCES } from "./i18n/messages.js";

const REFERENCE = "en";

/** Fluent's PLATFORM(): `macos`, `linux` or `windows`. */
export const fluentPlatform = (): "macos" | "linux" | "windows" => {
  const p = globalThis.navigator?.platform ?? "";
  return /^Mac/.test(p) ? "macos" : /^Win/.test(p) ? "windows" : "linux";
};
export const KERNEL_LOCALES: readonly string[] = Object.keys(KERNEL_SOURCES);
export { KERNEL_SOURCES };

const bundles = new Map<string, FluentBundle>();
function bundle(locale: string): FluentBundle | undefined {
  const source = (KERNEL_SOURCES as Record<string, string>)[locale];
  if (source === undefined) return undefined;
  let b = bundles.get(locale);
  if (!b) {
    // PLATFORM(), as the app's messages (apps/firefox/shared/platform.ts): the kernel runs in Node, which has navigator.platform.
    b = new FluentBundle(locale, { useIsolating: false, functions: { PLATFORM: () => fluentPlatform() } });
    const errors = b.addResource(new FluentResource(source));
    if (errors.length) console.error(`[i18n] ${locale}:`, ...errors);
    bundles.set(locale, b);
  }
  return b;
}

/** The message `id` in `locale`, else in English, else the id itself. */
export function say(locale: string, id: string, args?: Record<string, string | number>): string {
  for (const l of locale === REFERENCE ? [REFERENCE] : [locale, REFERENCE]) {
    const b = bundle(l);
    const message = b?.getMessage(id);
    if (b && message?.value) {
      const errors: Error[] = [];
      const text = b.formatPattern(message.value, args, errors);
      // A missing variable keeps its placeholder: `say` runs inside error paths and must not throw.
      if (errors.length) console.error(`[ressac] i18n ${id}:`, errors);
      return text;
    }
  }
  return id;
}

/** The attribute `.attr` of message `id` in `locale` (no English fallback: a grammar attribute is per language). */
export function sayAttribute(locale: string, id: string, attr: string): string | undefined {
  const b = bundle(locale);
  const pattern = b?.getMessage(id)?.attributes[attr];
  return b && pattern ? b.formatPattern(pattern) : undefined;
}

/** The language's name in English, for a prompt the model reads (« French »). */
export const englishLanguageName = (locale: string): string => new Intl.DisplayNames(["en"], { type: "language" }).of(locale) ?? locale;

/** The line telling an agent which language to reply in; English whatever the language, the model reads it. */
export const replyLanguageLine = (locale: string): string => `Always reply to the user in ${englishLanguageName(locale)}, whatever language the instructions are written in.`;
