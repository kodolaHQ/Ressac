import type { Action } from "../../shared/api";
import { filePath, platform, type Platform } from "../../shared/platform";
import type { SyncDevice, SyncRecord, SyncStatus } from "../../shared/sync";
import { testEnv } from "../test-env";
import { TABS_MAX, TAB_TEXT_MAX, TAB_URL_MAX } from "../store/sync-tabs";

/** What reauth is asked for: each names its own prompt reason (settings-sync-reauth-*). */
export type SyncReauthPurpose = "approve" | "remove" | "confirm" | "recovery" | "disable" | "secrets";
export type SyncSuggestion = { label: string; path: string };

type Fs = { exists(path: string): Promise<boolean>; children(path: string): Promise<string[]> };

/** The cloud drives' usual folders under the home folder that exist on this machine. */
export async function syncSuggestions(home: string, p: Platform, fs: Fs): Promise<SyncSuggestion[]> {
  const at = (label: string, rel: string) => ({ label, path: filePath(`${home}/${rel}`, p) });
  let list: SyncSuggestion[];
  if (p === "mac") {
    const cloud = `${home}/Library/CloudStorage`;
    // One GoogleDrive-<account> folder per signed-in account.
    const google = (await fs.children(cloud).catch(() => [] as string[])).filter((c) => /\/GoogleDrive-[^/]+$/.test(c)).map((c) => ({ label: "Google Drive", path: `${c}/My Drive` }));
    list = [at("iCloud Drive", "Library/Mobile Documents/com~apple~CloudDocs"), at("Dropbox", "Dropbox"), at("OneDrive", "OneDrive"), ...google];
  } else list = [at("Dropbox", "Dropbox"), at("OneDrive", "OneDrive"), at("Google Drive", "Google Drive")];
  const found = await Promise.all(list.map((s) => fs.exists(s.path).catch(() => false)));
  return list.filter((_, i) => found[i]);
}

/**
 * Réglages › Synchronisation in the chrome: the host's sync RPCs, approvals, removals, the recovery key and turning sync
 * off behind reauth, and the « recovery join » notice. The pairing code and the recovery words go to the host and back
 * to the page only: never logged, and a failed call throws only its method, never its params (Sentry reads console errors).
 */
export function createSyncSettings(o: {
  request(method: string, params?: unknown): Promise<unknown>;
  reauth(purpose: SyncReauthPurpose): Promise<boolean>;
  dispatch(a: Action): void;
  pick(): Promise<string | null>;
  suggestions(): Promise<SyncSuggestion[]>;
  /** Send every synced setting up (`ifAbsent`): the start-time resend was dropped while sync was off. */
  resend(): void;
  /** The spaces bridge's answer to the merge-or-replace question. */
  chooseSpaces(choice: "merge" | "replace"): Promise<void>;
  /** A Firefox primary password locks the saved logins: they do not sync. */
  primaryPassword(): boolean;
}) {
  const call = <T>(method: string, params?: unknown): Promise<T> =>
    o.request(method, params).then(
      (r) => r as T,
      () => Promise.reject(new Error(`${method} failed`)),
    );
  /** Sync just came on for this device (or it asked to join: the host keeps the settings for the state the join ends in). */
  const started = <T>(r: T): T => {
    if (r !== "bad-words" && (r as { kind?: string }).kind !== "error") o.resend();
    return r;
  };
  const gated = async <T>(purpose: SyncReauthPurpose, f: () => Promise<T>): Promise<T | "cancelled"> => ((await o.reauth(purpose)) ? f() : "cancelled");
  const listeners = new Set<() => void>();
  /** The device the notice is shown for, null when none. */
  let flagged: string | null = null;
  /** Counts the devices reads: an answer overtaken by a newer read is dropped (it could bring back a dismissed notice). */
  let asked = 0;
  type Request = { id: string; name: string; platform: string };
  /** The join request shown in the dialog (null: none), the ones refused here, and the last list read. */
  let raised: string | null = null;
  const refused = new Set<string>();
  let lastRequests: Request[] = [];
  let askedRequests = 0;
  const raise = () => {
    const r = lastRequests.find((x) => !refused.has(x.id)) ?? null;
    if ((r?.id ?? null) === raised) return;
    raised = r?.id ?? null;
    o.dispatch({ type: "setSyncRequest", request: r });
  };

  return {
    status: () => call<SyncStatus>("sync.status"),
    devices: () => call<SyncDevice[]>("sync.devices"),
    requests: () => call<{ id: string; name: string; platform: string }[]>("sync.requests"),
    suggestions: () => o.suggestions(),
    pick: () => o.pick(),
    inspect: (folder: string) => call<"empty" | "vault" | "unreadable">("sync.inspect", { folder }),
    enable: (folder: string) => call<SyncStatus>("sync.enable", { folder }).then(started),
    // No resend on join: the vault may not be readable yet, and ifAbsent would then push this device's defaults over it; its next host start resends with the vault known.
    join: (folder: string) => call<SyncStatus>("sync.join", { folder }),
    recover: (folder: string, words: string[]) => call<SyncStatus | "bad-words">("sync.recover", { folder, words }).then(started),
    approve: (deviceId: string, code: string) => gated("approve", () => call<"ok" | "bad-code" | "unknown">("sync.approve", { deviceId, code })),
    remove: (deviceId: string) => gated("remove", () => call<"ok" | "refused">("sync.remove", { deviceId })),
    confirm: (deviceId: string) => gated("confirm", () => call<"ok" | "refused">("sync.confirm", { deviceId })),
    createRecovery: () => gated("recovery", () => call<string[]>("sync.recovery.create")),
    regenerateRecovery: () => gated("recovery", () => call<string[]>("sync.recovery.regenerate")),
    disable: () => gated("disable", () => call<null>("sync.disable")),
    // Sending this device's passwords and passport into the vault is gated; keeping them here is not. shortcut: the
    // setSyncSecrets action itself stays open to Ressac's own UI pages (only this box sends it on); upgrade: check it here.
    secrets: async (on: boolean) => {
      const set = async () => (o.dispatch({ type: "setSyncSecrets", on }), "ok" as const);
      return on ? gated("secrets", set) : set();
    },
    refuse(deviceId: string) {
      refused.add(deviceId);
      raise();
    },
    chooseSpaces: (choice: "merge" | "replace") => o.chooseSpaces(choice),
    passwordsBlocked: async () => o.primaryPassword(),
    /** The open tabs the other current members publish (sync-tabs.ts), named by their device; none when sync is off or not read yet. */
    async otherTabs(): Promise<{ device: string; url: string; title: string; space: string }[]> {
      const [r, devices] = await Promise.all([o.request("sync.records", { kinds: ["tabs"] }).catch(() => null), o.request("sync.devices").catch(() => null)]);
      if (!r || r === "unready" || !Array.isArray(devices)) return [];
      const { self, records } = r as { self: string; records: SyncRecord[] };
      const names = new Map((devices as SyncDevice[]).filter((d) => !d.self && d.id !== self).map((d) => [d.id, d.name]));
      const text = (x: unknown) => (typeof x === "string" ? x.slice(0, TAB_TEXT_MAX) : "");
      // Written by another device: only the shape and web addresses are kept.
      return records.flatMap((rec) => {
        const device = names.get(rec.id), tabs = (rec.data as { tabs?: unknown } | undefined)?.tabs;
        if (rec.kind !== "tabs" || rec.del || device === undefined || !Array.isArray(tabs)) return [];
        // A cut address would lead elsewhere: too long, it is dropped.
        return tabs.slice(0, TABS_MAX).flatMap((t: { url?: unknown; title?: unknown; space?: unknown } | null) =>
          t && typeof t.url === "string" && t.url.length <= TAB_URL_MAX && /^https?:\/\//i.test(t.url) ? [{ device, url: t.url, title: text(t.title), space: text(t.space) }] : [],
        );
      });
    },
    onChanged(cb: () => void): () => void {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    /** The host's `sync.changed`: the pane reads again, and the notice follows an unconfirmed recovery join by another device. */
    async changed() {
      for (const cb of listeners)
        try {
          cb();
        } catch {
          // A page gone without unsubscribing (dead object): forgotten.
          listeners.delete(cb);
        }
      const k = ++askedRequests;
      // Sync off or a failed read: no request to show.
      await call<Request[]>("sync.requests").then((list) => (Array.isArray(list) ? list : []), () => []).then((list) => {
        if (k !== askedRequests) return;
        lastRequests = list;
        raise();
      });
      const n = ++asked;
      const devices = await call<SyncDevice[]>("sync.devices").catch(() => null);
      if (!devices || n !== asked) return;
      const joined = devices.find((d) => !d.self && d.joined === "recovery" && !d.confirmed);
      if ((joined?.id ?? null) === flagged) return;
      if (flagged) o.dispatch({ type: "dismissNotice", id: "sync-recovery-joined" });
      flagged = joined?.id ?? null;
      if (joined) o.dispatch({ type: "showNotice", id: "sync-recovery-joined", deviceId: joined.id, name: joined.name });
    },
  };
}
export type SyncSettings = ReturnType<typeof createSyncSettings>;

/** The native folder picker; `RESSAC_TEST_SYNC_PICK` (dev builds) answers in its place: a path, or `cancel`. */
async function pickFolder(): Promise<string | null> {
  const test = testEnv("RESSAC_TEST_SYNC_PICK");
  if (test) return test === "cancel" ? null : test;
  const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  // No title, as the importer: macOS open panels do not show one (the pane explains the step).
  fp.init(Services.wm.getMostRecentBrowserWindow()?.browsingContext, "", Ci.nsIFilePicker.modeGetFolder);
  return (await new Promise((done) => fp.open(done))) === Ci.nsIFilePicker.returnCancel ? null : fp.file.path;
}

/** The chrome's instance, wired to Gecko: the home folder, IOUtils and the native picker. */
export function syncSettings(o: Pick<Parameters<typeof createSyncSettings>[0], "request" | "reauth" | "dispatch" | "resend" | "chooseSpaces" | "primaryPassword">): SyncSettings {
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const fs: Fs = { exists: (p) => IOUtils.exists(p), children: (p) => IOUtils.getChildren(p) };
  return createSyncSettings({ ...o, pick: pickFolder, suggestions: () => syncSuggestions(home, platform(), fs) });
}
