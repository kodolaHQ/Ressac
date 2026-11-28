/**
 * What a widget's display receives by postMessage. `day` (YYYY-MM-DD): the day of the item clicked in « Votre journée »,
 * only when its detail is open; a widget that ignores it is unchanged.
 */
export function widgetMessage(o: {
  data: unknown;
  size: { w: number; h: number };
  px: { width: number; height: number };
  state: { status: string; lastUpdate: string | null };
  day?: string | undefined;
}) {
  return {
    type: "widget" as const,
    data: o.data,
    size: o.size,
    px: o.px,
    state: o.state,
    ...(o.day ? { day: o.day } : {}),
  };
}
