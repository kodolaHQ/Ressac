import { beforeEach, expect, it, vi } from "vitest";

// chrome/store/updates.ts at quit, with a fake updater: a downloaded update decide() has not passed is dropped, since
// Firefox would apply it at the next launch before Ressac's version check runs.
const observers = new Map<string, (() => void)[]>();
const notify = (topic: string) => observers.get(topic)?.forEach((f) => f());
let listener: (status: string) => void = () => {};
let current: { displayVersion: string } | null = null;
const cleanup = vi.fn(async () => {});
const blockers: string[] = [];
const dispatch = vi.fn();

class AppUpdater {
  static STATUS = { debugStringFor: (s: string) => s };
  get update() {
    return current;
  }
  addListener(f: (status: string) => void) {
    listener = f;
  }
  check = async () => {};
  stop() {}
}
const g = globalThis as any;
g.__RESSAC_VERSION__ = "0.1.30";
g.Ci = { nsIApplicationUpdateService: { STATE_DOWNLOADING: 3 }, nsIUpdateManager: {}, nsIFile: {}, nsIAppStartup: {} };
g.Cc = {
  "@mozilla.org/updates/update-service;1": { getService: () => ({ disabled: false, elevationRequired: false, currentState: 0, stopDownload: async () => {} }) },
  "@mozilla.org/updates/update-manager;1": { getService: () => ({ cleanupActiveUpdates: cleanup, internal: { reload: async () => {} }, getReadyUpdate: async () => current }) },
};
g.ChromeUtils = {
  importESModule: (url: string) =>
    url.includes("AsyncShutdown") ? { AsyncShutdown: { profileBeforeChange: { addBlocker: (name: string) => blockers.push(name) } } } : { AppUpdater },
};
g.IOUtils = { readUTF8: async () => `<key>CFBundleShortVersionString</key><string>${current?.displayVersion}</string>` };
g.Services = {
  ww: { registerNotification() {} },
  obs: { addObserver: (f: () => void, topic: string) => observers.set(topic, [...(observers.get(topic) ?? []), f]) },
  dirsvc: { get: () => ({ append() {}, path: "/x" }) },
  vc: { compare: (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }) },
};
const { installUpdates } = await import("../chrome/store/updates");

beforeEach(() => {
  observers.clear();
  cleanup.mockClear();
  blockers.length = 0;
  current = null;
  dispatch.mockClear();
  installUpdates(dispatch, () => {});
});

const ready = async (version: string) => {
  current = { displayVersion: version };
  listener("READY_FOR_RESTART");
  // decide() runs once the staged version is read.
  await vi.waitFor(() => expect(dispatch).toHaveBeenLastCalledWith({ type: "setUpdate", update: { phase: "ready", version, progress: null } }));
};

it("drops a downloaded update still unchecked at quit", () => {
  notify("update-downloaded");
  notify("quit-application");
  expect(cleanup).toHaveBeenCalledOnce();
  expect(blockers).toEqual(["Ressac: drop an unchecked update"]);
});

it("keeps a downloaded update decide() passed", async () => {
  notify("update-downloaded");
  await ready("0.1.31");
  notify("quit-application");
  expect(cleanup).not.toHaveBeenCalled();
});

it("a new download after a passed one is unchecked again", async () => {
  notify("update-downloaded");
  await ready("0.1.31");
  notify("update-downloaded");
  notify("quit-application");
  expect(cleanup).toHaveBeenCalledOnce();
});

it("touches nothing at quit when nothing was downloaded", () => {
  notify("quit-application");
  expect(cleanup).not.toHaveBeenCalled();
  expect(blockers).toEqual([]);
});

// Staging is on by default (app.update.staging.enabled): Firefox then sends update-staged, never update-downloaded.
it("drops a staged update still unchecked at quit", () => {
  notify("update-staged");
  notify("quit-application");
  expect(cleanup).toHaveBeenCalledOnce();
});

it("drops an update whose staging is still running at quit", () => {
  listener("STAGING");
  notify("quit-application");
  expect(cleanup).toHaveBeenCalledOnce();
});

it("keeps a staged update decide() passed", async () => {
  listener("STAGING");
  notify("update-staged");
  await ready("0.1.31");
  notify("quit-application");
  expect(cleanup).not.toHaveBeenCalled();
});

// T1-08a: with no staged app, only update.xml's unsigned version would judge it, so it is refused (the DMG link stays).
it("refuses a ready update that could not be staged, and shows the DMG link", async () => {
  const read = g.IOUtils.readUTF8;
  g.IOUtils.readUTF8 = async () => Promise.reject(new Error("no Updated.app"));
  try {
    current = { displayVersion: "0.1.31" };
    listener("READY_FOR_RESTART");
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce());
    expect(dispatch).toHaveBeenLastCalledWith({ type: "setUpdate", update: { phase: "failed", version: null, progress: null } });
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ phase: "ready" }) }));
  } finally {
    g.IOUtils.readUTF8 = read;
  }
});
