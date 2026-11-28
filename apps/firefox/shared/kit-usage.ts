// Shared by the chrome (the served copy's safety sheet) and the host (the home's « nouveau style » offer).

/** A class attribute (also inside a JS string, quotes escaped) holding a token that starts with `r-`. */
const KIT_CLASS = /\bclass\s*=\s*\\?["'](?:[^"']*\s)?r-[\w-]/i;
const KIT_TOKEN = /var\(\s*--r-/;

/** The display uses Ressac's style kit: an `r-*` class or a `var(--r-*)` token. */
export const usesKit = (html: string): boolean => KIT_CLASS.test(html) || KIT_TOKEN.test(html);
