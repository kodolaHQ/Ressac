/** The home theme's colours a display receives, as the style kit's tokens (`--r-text`, `--r-muted`, `--r-accent`, `--r-line`). */
export type WidgetTheme = { text?: string | undefined; muted?: string | undefined; accent?: string | undefined; line?: string | undefined };

/** The context key under which the home gives its frames a getter of the current WidgetTheme (none outside the home). */
export const HOME_THEME = Symbol("home-theme");

const COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * What a widget's display receives by postMessage. `day` (YYYY-MM-DD): the day of the item clicked in « Votre journée »,
 * only when its detail is open; a widget that ignores it is unchanged. `theme`: the home theme's #rrggbb colours, only
 * those that are valid, absent when there is none.
 */
export function widgetMessage(o: {
  data: unknown;
  size: { w: number; h: number };
  px: { width: number; height: number };
  state: { status: string; lastUpdate: string | null };
  day?: string | undefined;
  theme?: WidgetTheme | undefined;
}) {
  const theme = Object.fromEntries(Object.entries(o.theme ?? {}).filter(([, v]) => typeof v === "string" && COLOR.test(v)));
  return {
    type: "widget" as const,
    data: o.data,
    size: o.size,
    px: o.px,
    state: o.state,
    ...(o.day ? { day: o.day } : {}),
    ...(Object.keys(theme).length ? { theme } : {}),
  };
}
