import type { Action } from "../../shared/api";
import type { UpdatePhase } from "../../shared/model";
import type { ReportedError } from "../../shared/telemetry";
import { dropUpdate, isSignatureFailure, plistVersion, updatePhase } from "../../core/update";
import { relaunchAfterQuit, relaunchEnv } from "./relaunch";
import { testEnv } from "../test-env";

const PHASES: readonly UpdatePhase[] = ["idle", "checking", "downloading", "ready", "failed", "unreachable", "unwritable", "disabled"];

/**
 * Firefox's updater (AppUpdater) mirrored into the state's `update`. One check at start; Firefox's own timer keeps
 * checking (app.update.interval), and a download it starts is followed through a new check.
 */
export function installUpdates(dispatch: (a: Action) => void, report: (e: ReportedError) => void): { check(): void; restart(): void } {
  // Firefox's About window has its own update block (download, restart button): Ressac's card and À propos are the ones.
  Services.ww.registerNotification((subject: unknown, topic: string) => {
    if (topic !== "domwindowopened") return;
    const win = subject as unknown as Window;
    win.addEventListener(
      "DOMContentLoaded",
      () => {
        if (win.document.documentURI === "chrome://browser/content/aboutDialog.xhtml") win.document.getElementById("updateBox")?.setAttribute("hidden", "true");
      },
      { once: true },
    );
  });
  // RESSAC_TEST_UPDATE=<phase>:<version> (e.g. ready:0.1.5): the dev app's policy disables the updater, so tests set the state.
  const test = testEnv("RESSAC_TEST_UPDATE");
  if (test) {
    const [phase, version = null] = test.split(":");
    if (PHASES.includes(phase as UpdatePhase)) dispatch({ type: "setUpdate", update: { phase: phase as UpdatePhase, version, progress: null } });
    return {
      check() {},
      restart() {
        const file = testEnv("RESSAC_TEST_REVEAL");
        if (file) void IOUtils.writeUTF8(file, "restart\n", { mode: "appendOrCreate" }).catch((e: unknown) => console.warn("[update] restart not noted:", e));
      },
    };
  }
  const aus = Cc["@mozilla.org/updates/update-service;1"].getService(Ci.nsIApplicationUpdateService);
  const um = Cc["@mozilla.org/updates/update-manager;1"].getService(Ci.nsIUpdateManager);
  // Drops a download in progress and a ready update: Firefox applies a ready one at the next launch.
  // cleanupActiveUpdates leaves the updater's state as it was (still "downloading"): every later check would wait on the
  // dropped download. reload(true) is what puts it back to idle.
  const discard = () =>
    aus
      .stopDownload()
      .then(() => um.internal.reload(true))
      .then(() => um.cleanupActiveUpdates())
      .catch((e: unknown) => console.error("[update] update not discarded:", e));
  // macOS reports a non-writable app as updatable "with elevation" (UpdateService getCanApplyUpdates), so MANUAL_UPDATE
  // never comes: the download would end in pending-elevate and Firefox's elevation window at the next launch.
  if (!aus.disabled && aus.elevationRequired) {
    dispatch({ type: "setUpdate", update: { phase: "unwritable", version: null, progress: null } });
    // Firefox's background check skips an update needing elevation for this Gecko version (UpdateService #selectUpdate).
    for (const pref of ["app.update.elevate.version", "app.update.elevate.never"]) Services.prefs.setCharPref(pref, Services.appinfo.version);
    void discard();
    // shortcut: an update on a new Gecko version still downloads in the background and is only dropped once downloaded;
    // block the timer itself if engine updates ship to non-writable installs.
    Services.obs.addObserver(discard, "update-downloaded");
    return { check() {}, restart() {} };
  }
  const { AppUpdater } = ChromeUtils.importESModule("resource://gre/modules/AppUpdater.sys.mjs");
  const { UpdateUtils } = ChromeUtils.importESModule("resource://gre/modules/UpdateUtils.sys.mjs");
  const updater = new AppUpdater();
  const stale = (phase: UpdatePhase, version: string | null, staged: string | null) =>
    dropUpdate(phase, version, staged, __RESSAC_VERSION__, (a, b) => Services.vc.compare(a, b));
  // null when the update could not be staged (no Updated.app): decide() then refuses it.
  const stagedVersion = async (): Promise<string | null> => {
    const f = Services.dirsvc.get("UpdRootD", Ci.nsIFile);
    for (const part of ["updates", "0", "Updated.app", "Contents", "Info.plist"]) f.append(part);
    return plistVersion(await IOUtils.readUTF8(f.path).catch(() => ""));
  };
  const show = (phase: UpdatePhase, version: string | null, progress: number | null): void => {
    if (phase === "ready")
      void stagedVersion().then(
        (staged) => decide(phase, version, progress, staged),
        (e: unknown) => (console.error("[update] staged version not read:", e), decide(phase, version, progress, null)),
      );
    else decide(phase, version, progress, null);
  };
  // A downloaded update that decide() has not passed yet. Firefox applies a pending update at the next launch, before
  // this code runs, so one still unjudged at quit is dropped then (it downloads again at the next check).
  // update-downloaded only fires when staging is off; the default path stages and sends update-staged instead.
  let unjudged = false;
  for (const topic of ["update-downloaded", "update-staged"]) Services.obs.addObserver(() => (unjudged = true), topic);
  Services.obs.addObserver(() => {
    if (!unjudged) return;
    // The ready update goes synchronously, before profile-before-change; the blocker waits for a download's cancel.
    const done = um.cleanupActiveUpdates().catch((e: unknown) => console.error("[update] unchecked update not dropped:", e));
    const { AsyncShutdown } = ChromeUtils.importESModule("resource://gre/modules/AsyncShutdown.sys.mjs");
    AsyncShutdown.profileBeforeChange.addBlocker("Ressac: drop an unchecked update", () => done);
  }, "quit-application");
  const decide = (phase: UpdatePhase, version: string | null, progress: number | null, staged: string | null): void => {
    const old = stale(phase, version, staged);
    // A ready update with no staged app could only be judged by update.xml's unsigned version: refused, the DMG link stays.
    if (old || (phase === "ready" && staged === null)) {
      // shortcut: a refused update (stale, or not staged) downloads again every app.update.interval; stop the timer after a refusal if testers report it.
      dispatch({ type: "setUpdate", update: { phase: old ? "idle" : "failed", version: null, progress: null } });
      updater.stop();
      void discard();
    } else {
      if (phase === "ready") unjudged = false;
      dispatch({ type: "setUpdate", update: { phase, version, progress } });
    }
  };
  updater.addListener((status: number, progress?: number, progressMax?: number) => {
    const key = AppUpdater.STATUS.debugStringFor(status) ?? "";
    const phase = updatePhase(key);
    // Staging starts once the download is complete: a quit during it must drop the update too.
    if (key === "STAGING") unjudged = true;
    const update = updater.update as { displayVersion?: string; errorCode?: number } | null;
    const version = update?.displayVersion ?? null;
    // The check found an update and waits for a go (checkOnly): an old one is refused here, before any download.
    if (key === "DOWNLOAD_AND_INSTALL") {
      void (async () => {
        const old = stale("downloading", version, null);
        // Awaited even for an old one: AppUpdater starts its stoppable wait right after this call, an earlier stop is lost.
        const auto = await UpdateUtils.getAppUpdateAutoEnabled().catch(() => false);
        if (auto && !old && !aus.manualUpdateOnly) updater.allowUpdateDownload();
        else updater.stop();
      })();
      return;
    }
    const percent = phase === "downloading" && progress != null && progressMax ? Math.min(100, Math.round((progress / progressMax) * 100)) : null;
    // A check that finds the update already pending reports READY with no update object: its version is the manager's.
    if (phase === "ready" && !version)
      void um.getReadyUpdate().then(
        (u: { displayVersion?: string } | null) => show(phase, u?.displayVersion ?? null, null),
        (e: unknown) => console.error("[update] ready update not read:", e),
      );
    else show(phase, version, percent);
    // shortcut: reads the errorCode AppUpdater's own update object carries; a refusal only seen at apply time (after the
    // restart) is not reported here.
    if (phase === "failed" && isSignatureFailure(update?.errorCode ?? 0))
      report({ source: "chrome", type: "UpdateVerificationFailed", message: `update ${version ?? "?"} refused, error ${update?.errorCode}` });
  });
  const check = () =>
    void (async () => {
      // Firefox's timer downloads without asking: an old one is dropped before the updater waits on it.
      if (aus.currentState === Ci.nsIApplicationUpdateService.STATE_DOWNLOADING) {
        const update = (await um.getDownloadingUpdate()) as { displayVersion?: string } | null;
        if (stale("downloading", update?.displayVersion ?? null, null)) await discard();
      }
      await updater.check({ checkOnly: true });
    })().catch((e: unknown) => console.error("[update] check failed:", e));
  // A download Firefox's timer starts in the background: a new check follows it to READY_FOR_RESTART (ignored while busy).
  // Only "update-staged" fires by default: "update-downloading" needs app.update.notifyDuringDownload, "update-downloaded" staging off.
  for (const topic of ["update-downloading", "update-downloaded", "update-staged"]) Services.obs.addObserver(check, topic);
  check();
  return {
    check,
    restart() {
      relaunchAfterQuit(relaunchEnv());
      Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
    },
  };
}
