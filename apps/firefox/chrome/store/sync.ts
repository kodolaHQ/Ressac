import type { Action } from "../../shared/api";
import type { BrowserState } from "../../shared/model";
import { SYNCED_SETTINGS, withOllamaUrl } from "../../shared/settings";
import type { SyncRecord } from "../../shared/sync";

// Settings are plain JSON, so JSON equality is a deep equal (no node:util in the chrome).
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Options = { request(method: string, params: unknown): Promise<unknown>; dispatch(a: Action): void };

/** Carries the synced settings to the host (`sync.put`) and back (`sync.apply`). A failed sync never breaks a settings change. */
export function createSettingsSync(o: Options) {
  const put = (state: BrowserState, keys: readonly string[], ifAbsent?: true) => {
    const s = state.settings as Record<string, unknown>;
    if (!keys.length) return;
    // Rejected only while sync is off (or no host): ignored, `all` resends everything at the next start. A vault that refuses a change keeps it pending on the host.
    void o.request("sync.put", { changes: keys.map((id) => ({ kind: "setting", id, data: s[id] })), ...(ifAbsent && { ifAbsent }) }).catch(() => {});
  };
  return {
    changed(state: BrowserState, previous: BrowserState, action?: Action) {
      if (action?.type === "applySyncedSettings" || state.settings === previous.settings) return;
      const s = state.settings as Record<string, unknown>, p = previous.settings as Record<string, unknown>;
      // An engine's Ollama address alone is this machine's: no put (it still goes along with the engine's other changes, for older devices).
      put(state, SYNCED_SETTINGS.filter((k) => !same(withOllamaUrl(k, s[k]), withOllamaUrl(k, p[k]))));
    },
    arrived(records: SyncRecord[]) {
      const settings = Object.fromEntries(records.filter((r) => r.kind === "setting" && !r.del).map((r) => [r.id, r.data]));
      if (Object.keys(settings).length) o.dispatch({ type: "applySyncedSettings", settings });
    },
    all(state: BrowserState) {
      // A start-time resend: never overwrite what the vault already holds (another device's newer choice).
      put(state, SYNCED_SETTINGS, true);
    },
  };
}
