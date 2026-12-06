import { privateTab, type BrowserState } from "../../shared/model";

export const TABS_MAX = 200;
// shortcut: every write is a chunk in the vault, so once a minute at most; a vault compaction would allow more often.
export const TABS_EVERY_MS = 60_000;

/** This device's open web tabs of public spaces, as the other devices see them in their command bar. */
const published = (s: BrowserState) =>
  Object.values(s.tabs)
    .filter((t) => /^https?:\/\//i.test(t.url) && !privateTab(s, t))
    .slice(0, TABS_MAX)
    .map((t) => ({ url: t.url, title: t.title, space: s.spaces.find((x) => x.id === t.spaceId)!.name }));

/**
 * Publishes this device's open tabs as one `tabs` record under its device id: once per `TABS_EVERY_MS` at most, a change
 * inside the window goes out at its end. Requests may fail (host restarting, sync off): nothing here throws, and the
 * list is written again at the next change or the window's end.
 */
export function createTabsSync(o: { request(method: string, params?: unknown): Promise<unknown>; state(): BrowserState; now?(): number }) {
  const now = o.now ?? Date.now;
  /** The list last put with success, as JSON. */
  let written: string | null = null;
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const write = async () => {
    timer = null;
    const wait = last + TABS_EVERY_MS - now();
    if (wait > 0) return void (timer = setTimeout(write, wait));
    const tabs = published(o.state());
    const json = JSON.stringify(tabs);
    if (json === written) return;
    last = now();
    try {
      const r = (await o.request("sync.records", { kinds: ["tabs"] })) as { self: string } | null | "unready";
      if (!r || r === "unready") return;
      await o.request("sync.put", { changes: [{ kind: "tabs", id: r.self, data: { tabs } }] });
      written = json;
    } catch {
      // Retried at the next change.
    }
  };

  return {
    /** A store listener: the tabs or spaces changed. */
    changed(state: BrowserState, previous: BrowserState) {
      if ((state.tabs === previous.tabs && state.spaces === previous.spaces) || timer) return;
      void write();
    },
  };
}
