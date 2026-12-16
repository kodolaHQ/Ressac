import type { TabId } from "../../shared/model";
import type { RessacStore } from "../store";
import { TAB_ID } from "./tabs";

/**
 * The calls of this window's background tabs, for the sidebar's call bar: a tab that uses the camera or the microphone
 * when it is left gets `call` in the state, kept up to date by its actor until the call ends or the tab is shown again.
 * Returns the bar's buttons (`press`) and what takes the listeners down.
 */
export function mountCalls(win: any, store: RessacStore): { press(id: TabId, which: "mic" | "camera"): void; dispose(): void } {
  const gBrowser = win.gBrowser;
  const idOf = (tab: any): TabId | null => tab?.getAttribute?.(TAB_ID) ?? null;
  const tabOf = (id: TabId) => gBrowser.tabs.find((t: any) => idOf(t) === id);
  const actor = (tab: any) => {
    try {
      return tab.linkedBrowser.browsingContext?.currentWindowGlobal?.getActor("RessacCall");
    } catch {
      return undefined; // not an http(s) page
    }
  };
  /** Sites added without a build: pref `ressac.call.sites`, a JSON array of CallSite (shared/call-sites.ts). */
  const moreSites = (): unknown[] => {
    try {
      const more = JSON.parse(Services.prefs.getStringPref("ressac.call.sites", "[]"));
      return Array.isArray(more) ? more : [];
    } catch {
      return [];
    }
  };
  // The state comes from a web process: only two booleans of it enter the state, whatever it sent.
  const set = (id: TabId, call: unknown) => {
    const c = call && typeof call === "object" ? (call as Record<string, unknown>) : null;
    store.dispatch({ type: "setCall", id, call: c ? { mic: c.mic === true, camera: c.camera === true } : null });
  };

  /** To every frame of the tab: a call may be in one of them. */
  const tell = (browser: any, message: string) => {
    for (const context of browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? [])
      try {
        context.currentWindowGlobal?.getActor("RessacCall").sendAsyncMessage(message);
      } catch {
        // not an http(s) frame
      }
  };

  const onSelect = (e: any) => {
    const [shown, left] = [idOf(e.target), idOf(e.detail?.previousTab)];
    // A player the user closed may float again once the tab is left again.
    PictureInPicture.weakAutoPipBrowserClosedDeliberately.delete(e.target.linkedBrowser);
    tell(e.target.linkedBrowser, "call:back");
    if (shown && store.state.tabs[shown]?.call) {
      actor(e.target)?.sendAsyncMessage("call:unwatch");
      set(shown, null);
    }
    if (!left) return;
    void actor(e.detail.previousTab)
      ?.sendQuery("call:watch", moreSites())
      .then((call: any) => {
        // Shown again meanwhile: its call needs no bar.
        if (!call || gBrowser.selectedTab === e.detail.previousTab) return actor(e.detail.previousTab)?.sendAsyncMessage("call:unwatch");
        set(left, call);
        // A tab shown too briefly never tells it was hidden (chrome/store/call-player.ts). Nothing when it floats already.
        if (call.video) float(e.detail.previousTab);
      })
      .catch(() => {});
  };
  const { PictureInPicture } = ChromeUtils.importESModule("moz-src:///toolkit/components/pictureinpicture/PictureInPicture.sys.mjs") as any;
  /** Asks the tab's frames to float the call's videos, a few times: a site may show one a moment later. */
  const float = (tab: any) => {
    for (const ms of [300, 1000, 2500])
      win.setTimeout(() => {
        const browser = tab.linkedBrowser;
        // Not shown again meanwhile, and not a player the user closed.
        if (browser && gBrowser.selectedTab !== tab && !PictureInPicture.weakAutoPipBrowserClosedDeliberately.has(browser)) tell(browser, "call:leave");
      }, ms);
  };
  // A tab closed while its player was still opening leaves it behind (Firefox closes only a player already there).
  const onClose = (e: any) => {
    const browser = e.target.linkedBrowser;
    for (const ms of [0, 500, 2000])
      win.setTimeout(() => {
        for (const player of Services.wm.getEnumerator("Toolkit:PictureInPicture")) {
          const from = PictureInPicture.weakWinToBrowser.get(player);
          // Its tab's, or (last pass) one Firefox never tied to a tab: the tab went before the player was set up.
          if (from === browser || (ms === 2000 && !from?.isConnected)) player.close();
        }
      }, ms);
  };
  gBrowser.tabContainer.addEventListener("TabClose", onClose);
  gBrowser.tabContainer.addEventListener("TabSelect", onSelect);
  const observer = {
    observe(_subject: unknown, _topic: string, data: string) {
      const { browserId, call } = JSON.parse(data);
      const tab = gBrowser.tabs.find((t: any) => t.linkedBrowser?.browserId === browserId);
      const id = idOf(tab);
      if (!id || gBrowser.selectedTab === tab) return;
      // The page shows a video again: it floats again (the player closed with the last one). Nothing when it floats already.
      if (call?.video) float(tab);
      if (!call) actor(tab)?.sendAsyncMessage("call:unwatch");
      set(id, call);
    },
  };
  Services.obs.addObserver(observer, "ressac-call-state");
  return {
    press(id, which) {
      if (store.state.tabs[id]?.call) actor(tabOf(id))?.sendAsyncMessage("call:press", which);
    },
    dispose() {
      gBrowser.tabContainer.removeEventListener("TabSelect", onSelect);
      gBrowser.tabContainer.removeEventListener("TabClose", onClose);
      Services.obs.removeObserver(observer, "ressac-call-state");
    },
  };
}
