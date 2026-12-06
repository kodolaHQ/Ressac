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
  /** What was last put with success: the device id it went under and the list as JSON. */
  let written: { self: string; json: string } | null = null;
  /** Sync changed (first read, another vault, a new device id): the next write asks for the id even if the list did not change. */
  let recheck = true;
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let busy = false;
  let again = false;

  const write = async () => {
    timer = null;
    if (busy) return void (again = true);
    const wait = last + TABS_EVERY_MS - now();
    if (wait > 0) return void (timer = setTimeout(write, wait));
    // Most tab changes leave the list as it was: no host request then.
    if (!recheck && JSON.stringify(published(o.state())) === written?.json) return;
    busy = true;
    try {
      const r = (await o.request("sync.records", { kinds: ["tabs"] })) as { self: string } | null | "unready";
      if (!r || r === "unready") return;
      recheck = false;
      const tabs = published(o.state());
      const json = JSON.stringify(tabs);
      if (written?.self === r.self && written.json === json) return;
      last = now();
      await o.request("sync.put", { changes: [{ kind: "tabs", id: r.self, data: { tabs } }] });
      written = { self: r.self, json };
    } catch {
      // Retried at the next change.
    } finally {
      busy = false;
      if (again) {
        again = false;
        void write();
      }
    }
  };

  return {
    /** A store listener: the tabs or spaces changed. */
    changed(state: BrowserState, previous: BrowserState) {
      if ((state.tabs === previous.tabs && state.spaces === previous.spaces) || timer) return;
      void write();
    },
    /** At start and on each `sync.changed`: the list goes out under this device's id if it is not there yet. */
    refresh() {
      recheck = true;
      if (!timer) void write();
    },
  };
}
