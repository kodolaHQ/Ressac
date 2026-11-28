// Ressac's style kit, injected into every served widget display (after the guard, before the widget's HTML, so the
// widget's own sheet wins at equal specificity): the « Votre journée » tile's tokens, fonts and classes. It styles
// nothing but `body`, the `--r-*` tokens on `:root` and the `r-*` classes. A widget written without it keeps its own look,
// but for OLD_STYLE_SHEET (transparent page, the kit's font).

/**
 * Part of the served copies' key: a new kit (or guard) makes new copies. 3: the guard no longer applies a home theme.
 * 4: a display without the kit gets OLD_STYLE_SHEET.
 */
export const KIT_VERSION = 4;

/**
 * Added after the kit to a display written without it: no opaque page behind the tile, the kit's font for its bare text.
 * `!important` beats the widget's own sheet; an element that sets its own font keeps it, its colours stay.
 */
export const OLD_STYLE_SHEET = `<style data-ressac-old-style>html, body { background: transparent !important; } body { font-family: var(--r-body) !important; }</style>`;

const SOFT = "color-mix(in srgb, var(--r-text) 7%, transparent)";
const tint = (tone: string) => `color-mix(in srgb, var(--r-${tone}) 12%, transparent)`;

const face = (family: string, weight: string, base64: string) =>
  base64 ? `@font-face{font-family:"${family}";font-weight:${weight};font-style:normal;font-display:block;src:url("data:font/woff2;base64,${base64}") format("woff2")}` : "";

/** The kit's `<style>`; `fonts` are the woff2 files in base64 (empty: the font falls back to the system's). */
export function kitStyle(fonts: { display: string; body: string }): string {
  return `<style data-ressac-kit>
${face("Funnel Display", "300 800", fonts.display)}
${face("Geist", "300 700", fonts.body)}
:root {
  --r-text: #ECEEF2; --r-muted: #9AA1AD; --r-faint: #6E7581;
  --r-line: rgba(255,255,255,.10); --r-soft-line: rgba(255,255,255,.07); --r-surface: rgba(255,255,255,.05);
  --r-good: #7EE0A0; --r-fair: #C9D97A; --r-warn: #F2B866; --r-bad: #FF8A7A; --r-rain: #6FB3FF; --r-accent: #FF8FA8;
  --r-display: "Funnel Display", "Geist", system-ui, sans-serif;
  --r-body: "Geist", system-ui, -apple-system, sans-serif;
}
@media (prefers-color-scheme: light) {
  :root {
    --r-text: #15171C; --r-muted: #5D6470; --r-faint: #666D79;
    --r-line: rgb(21 23 28 / .10); --r-soft-line: rgb(21 23 28 / .07); --r-surface: rgb(21 23 28 / .04);
    --r-good: #1E7A45; --r-fair: #5E6B0F; --r-warn: #9A5800; --r-bad: #B83A2E; --r-rain: #1F5FBF; --r-accent: #C23A5E;
  }
}
body { margin: 0; background: transparent; font: 14px/1.45 var(--r-body); color: var(--r-text); }
.r-title { margin: 0; font: 400 clamp(20px, 4vw, 34px)/1.08 var(--r-display); text-wrap: balance; }
.r-title em { font-style: normal; color: var(--r-good); }
.r-sub { margin: 0; font: 300 16px/1.4 var(--r-display); color: color-mix(in oklab, var(--r-text) 80%, var(--r-muted)); }
.r-label { margin: 0; font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--r-muted); }
.r-figures { display: flex; gap: 36px; flex-wrap: wrap; }
.r-fig { display: flex; flex-direction: column; gap: 2px; }
.r-fig b { font: 400 28px/1 var(--r-display); font-variant-numeric: tabular-nums; }
.r-fig span { color: var(--r-muted); font-size: 12px; }
.r-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 32px; }
@media (max-width: 559px) { .r-cols { grid-template-columns: 1fr; } }
.r-section { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.r-rows { display: flex; flex-direction: column; }
.r-row { display: grid; grid-template-columns: 1fr auto; gap: 2px 12px; padding: 10px 0; border-top: 1px solid var(--r-soft-line); }
.r-note { color: var(--r-muted); font-size: 13px; grid-column: 1 / -1; }
.r-chip { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px; white-space: nowrap; align-self: start; }
.r-chip.good { color: var(--r-good); background: ${tint("good")}; }
.r-chip.fair { color: var(--r-fair); background: ${tint("fair")}; }
.r-chip.warn { color: var(--r-warn); background: ${tint("warn")}; }
.r-chip.bad { color: var(--r-bad); background: ${tint("bad")}; }
.r-verdict { display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border-radius: 10px; background: ${tint("good")}; color: var(--r-good); }
.r-verdict small { font-size: 11px; font-weight: 600; letter-spacing: .05em; text-transform: uppercase; opacity: .85; }
.r-verdict strong { font: 500 20px/1.2 var(--r-display); }
.r-lead { display: flex; flex-direction: column; gap: 6px; padding: 16px 18px; border-radius: 12px; background: var(--r-surface); border: 1px solid var(--r-soft-line); color: inherit; text-decoration: none; transition: background .12s; }
.r-lead strong { font: 400 22px/1.2 var(--r-display); text-wrap: balance; }
.r-lead p { margin: 0; color: color-mix(in oklab, var(--r-text) 75%, var(--r-muted)); max-width: 80ch; }
.r-list { display: flex; flex-direction: column; }
.r-item { display: flex; gap: 12px; align-items: baseline; padding: 11px 10px; margin: 0 -10px; border-radius: 8px; border-top: 1px solid var(--r-soft-line); color: inherit; text-decoration: none; transition: background .12s; }
/* Displays open links from buttons (ressacOpen): a button row looks like a link row. */
button.r-lead, button.r-item { font: inherit; text-align: start; cursor: pointer; }
button.r-item { background: none; border: 0; border-top: 1px solid var(--r-soft-line); }
.r-lead:hover, .r-item:hover { background: ${SOFT}; }
.r-foot { color: var(--r-faint); font-size: 12px; border-top: 1px solid var(--r-soft-line); padding-top: 10px; }
.r-button { display: inline-flex; align-items: center; padding: 6px 12px; border-radius: 10px; border: 1px solid var(--r-line); background: transparent; color: var(--r-muted); font: inherit; font-size: 13px; text-decoration: none; cursor: pointer; transition: background .12s, color .12s; }
.r-button:hover { background: ${SOFT}; color: var(--r-text); }
.r-lead:focus-visible, .r-item:focus-visible, .r-button:focus-visible { outline: 2px solid var(--r-accent); outline-offset: 1px; }
</style>`;
}

let fonts: Promise<{ display: string; body: string } | null> | null = null;

/** The tile's two woff2 (latin subsets) in base64, read once; null when they cannot be read (tried again next time). */
export function kitFonts(): Promise<{ display: string; body: string } | null> {
  const read = async (file: string) => {
    const body = new Uint8Array(await (await fetch(`chrome://browser/content/ressac/fonts/${file}`)).arrayBuffer());
    let binary = "";
    for (let i = 0; i < body.length; i += 0x8000) binary += String.fromCharCode(...body.subarray(i, i + 0x8000));
    return btoa(binary);
  };
  fonts ??= Promise.all([read("FunnelDisplay-latin.woff2"), read("Geist-latin.woff2")]).then(
    ([display, body]) => ({ display, body }),
    (e) => {
      console.warn("[widget] kit fonts not inlined:", e);
      fonts = null;
      return null;
    },
  );
  return fonts;
}
