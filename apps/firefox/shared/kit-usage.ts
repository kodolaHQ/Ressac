// Shared by the chrome (the served copy's safety sheet) and the host (the home's « nouveau style » offer).

/** The kit's classes (chrome/window/widget-kit.ts), keep in step with it. */
const KIT_CLASSES = "button|chip|cols|fig|figures|foot|item|label|lead|list|note|row|rows|section|sub|title|verdict";
/** A kit class however it is written: in a class attribute, a JS string (className, classList, a helper's argument), a selector. */
const KIT_CLASS = new RegExp(`(?:["'\`\\s.=])r-(?:${KIT_CLASSES})(?![\\w-])`);
const KIT_TOKEN = /var\(\s*--r-/;

/** The display uses Ressac's style kit: one of its `r-*` classes or a `var(--r-*)` token. */
export const usesKit = (html: string): boolean => KIT_CLASS.test(html) || KIT_TOKEN.test(html);
