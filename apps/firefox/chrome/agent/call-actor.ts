// The calls' actor: in a tab that uses the camera or the microphone, it opens Firefox's picture-in-picture on the call's
// videos, side by side, when the tab is left (chrome/store/call-player.ts), tells the call's state and works its
// microphone and camera for the sidebar's call bar (chrome/window/calls.ts). The child acts only on the parent's demand; the parent only relays a state.
// Packaged: a change here needs build:ui.

import { CALL_SITES, callKey, callKeyInit, type CallSite, type CallState } from "../../shared/call-sites";
import { mosaic } from "../../shared/call-mosaic";
import { platform } from "../../shared/platform";

const { setInterval, clearInterval } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

/** Firefox's actor in the player of `video`, undefined when it does not float. */
const playerOf = (video: any): any =>
  video?.isCloningElementVisually ? (ChromeUtils.importESModule("moz-src:///toolkit/actors/PictureInPictureChild.sys.mjs") as any).getActorFor(video) : undefined;

/** How often the watched state is read again (ms): the site's buttons and the capture change without an event of ours. */
const WATCH_MS = 500;
const CAPTURE_ENABLED = 1;
/** Readings without a video before the floating window closes: a site may replace its videos one moment to the next. */
const EMPTY_TICKS = 3;

/** A camera off may leave its video in the page, live and playing but hidden under an avatar (Jitsi). */
const SEEN = { visibilityProperty: true, opacityProperty: true };

/** A screen, window or tab captured here: only a captured track has a `resizeMode`, and only a camera's a `deviceId`. */
const ownScreen = (track: any): boolean => {
  const settings = track.getSettings();
  return !!settings.resizeMode && !settings.deviceId;
};

export class RessacCallParent extends JSWindowActorParent {
  receiveMessage(msg: { name: string; data: unknown }): void {
    // The tab's browser by its id: its window finds its own (chrome/window/calls.ts).
    if (msg.name === "call:state") Services.obs.notifyObservers(null, "ressac-call-state", JSON.stringify({ browserId: this.browsingContext.top.browserId, call: msg.data }));
  }
}

export class RessacCallChild extends JSWindowActorChild {
  private watch: number | undefined;
  /** The sites of the pref `ressac.call.sites`, sent by the parent with each watch: a web process does not get that pref. */
  private more: CallSite[] = [];
  /** The video Firefox's player follows: ours, never in the page, so a participant who leaves does not close the player. The mosaic covers it. */
  private anchor: any;
  /** Undefined while the player opens. */
  private layout: number | undefined;
  /** The participants' videos in the player, by the track they show. */
  private readonly tiles = new Map<any, any>();
  private shape = "";
  private empty = 0;
  /** Paused by the user, in the player. */
  private held = false;

  /** The camera's and the microphone's capture in this window: [camera, microphone], each on only while it sends. */
  private capture(): { any: boolean; camera: boolean; mic: boolean } {
    const camera = {} as { value: number };
    const mic = {} as { value: number };
    try {
      Cc["@mozilla.org/mediaManagerService;1"].getService(Ci.nsIMediaManagerService).mediaCaptureWindowState(this.contentWindow, camera, mic, {}, {}, {}, {});
    } catch {
      return { any: false, camera: false, mic: false };
    }
    return { any: !!camera.value || !!mic.value, camera: camera.value === CAPTURE_ENABLED, mic: mic.value === CAPTURE_ENABLED };
  }

  private site(): CallSite | undefined {
    const host = this.document.location?.hostname ?? "";
    return [...this.more, ...CALL_SITES].find((s) => {
      try {
        return new RegExp(s.host).test(host);
      } catch {
        return false;
      }
    });
  }

  /** The call's videos the page shows, the largest first, one per track; the screen the user shares is left out. */
  private videos(): { video: any; track: any; area: number }[] {
    const seen = new Set<any>();
    return [...this.document.querySelectorAll("video")]
      .map((video: any) => ({ video, track: video.srcObject?.getVideoTracks()[0], area: video.clientWidth * video.clientHeight }))
      .filter(({ video, track, area }) => track?.readyState === "live" && area > 0 && !video.paused && video.readyState >= 2 && video.checkVisibility(SEEN))
      .filter(({ track }) => !ownScreen(track))
      .sort((a, b) => b.area - a.area)
      .filter(({ track }) => !seen.has(track) && seen.add(track));
  }

  /** The track alone: with its sound too, the player's sound button would play the call twice; and the page may empty its own stream. */
  private only(track: any): any {
    return new (this.contentWindow as any).MediaStream([track]);
  }

  /** Opens the player on the call's videos; nothing outside a call, without a video, or when it floats already. */
  private async float(): Promise<void> {
    if (this.anchor && (this.layout === undefined || this.anchor.isCloningElementVisually)) return;
    this.unfloat();
    const win = this.contentWindow as any;
    const [first] = this.capture().any ? this.videos() : [];
    // The site already floats its own window, or the user one of the videos.
    if (!first || win.documentPictureInPicture?.window || [...this.document.querySelectorAll("video")].some((v: any) => v.isCloningElementVisually)) return;
    const anchor = (this.anchor = this.document.createElement("video") as any);
    anchor.muted = true;
    anchor.srcObject = this.only(first.track);
    try {
      await anchor.play();
      await win.windowGlobalChild.getActor("PictureInPictureLauncher").togglePictureInPicture({ video: anchor, reason: "AutoPip" }, false);
      const player = playerOf(anchor);
      // Shown again while it opened: Firefox closes only a player that was there when the tab was shown.
      if (this.anchor !== anchor) return void player?.closePictureInPicture({ reason: "Foregrounded" });
      if (!player) return this.unfloat();
      // The window's shape is the mosaic's, and it stays open when the anchor's own stream ends.
      for (const type of ["resize", "emptied"]) anchor.removeEventListener(type, player);
      // The player's play / pause button. A track that ends pauses the anchor too: not the others.
      for (const type of ["play", "pause"] as const)
        anchor.addEventListener(type, () => {
          if (anchor.ended) return;
          this.held = type === "pause";
          this.tiles.forEach((t) => t[type]());
        });
      this.layout = setInterval(() => this.layOut(), WATCH_MS);
      this.layOut();
    } catch {
      if (this.anchor === anchor) this.unfloat(); // the page went away, or the player did not open
    }
  }

  /** The tab is shown again: closes a player Firefox does not close itself, or the one still opening (float sees it). */
  private back(): void {
    const player = playerOf(this.anchor);
    this.unfloat();
    void player?.closePictureInPicture({ reason: "Foregrounded" });
  }

  /** Puts the call's present videos in the player: each one another view of the page's own track, nothing is copied. */
  private layOut(): void {
    const player = playerOf(this.anchor);
    if (!player) return this.unfloat();
    const videos = this.videos();
    if (!videos.length) {
      if (++this.empty < EMPTY_TICKS) return;
      void player.closePictureInPicture({ reason: "VideoElRemove" });
      return this.unfloat();
    }
    this.empty = 0;
    // Its participant's track ended: it follows another, or the player's button would stay on pause.
    if (this.anchor.ended) {
      this.anchor.srcObject = this.only(videos[0]!.track);
      if (!this.held) this.anchor.play().catch(() => {});
    }
    const doc = player.document;
    let grid = doc.getElementById("ressac-mosaic");
    if (!grid) {
      grid = doc.createElement("div");
      grid.id = "ressac-mosaic";
      grid.style.cssText = "position: fixed; inset: 0; display: grid; gap: 2px; background: #000";
      doc.body.append(grid);
      // Autoplay refused to every site: the page's capture lifts it for the page, not for the player's own document.
      doc.notifyUserGestureActivation();
    }
    const m = mosaic(videos.map((v) => v.area));
    const shown = videos.slice(0, m.shown);
    for (const [track, tile] of this.tiles)
      if (!shown.some((v) => v.track === track)) {
        tile.srcObject = null;
        tile.remove();
        this.tiles.delete(track);
      }
    for (const { video, track } of shown) {
      if (this.tiles.has(track)) continue;
      const tile = doc.createElement("video");
      // The page plays the sound.
      tile.muted = true;
      tile.autoplay = !this.held;
      tile.srcObject = this.only(track);
      // As on the page: one's own camera is often mirrored.
      tile.style.cssText = `width: 100%; height: 100%; min-width: 0; min-height: 0; object-fit: contain; ${video.getTransformToViewport().a < 0 ? "transform: scaleX(-1)" : ""}`;
      grid.append(tile);
      this.tiles.set(track, tile);
    }
    grid.style.gridTemplateColumns = `repeat(${m.columns}, minmax(0, 1fr))`;
    grid.style.gridTemplateRows = m.rows.map((r) => `minmax(0, ${r}fr)`).join(" ");
    // Side by side, a video keeps its place while the page reorders its own (Map order); a featured one goes first.
    const order = m.featured ? shown.map((v) => v.track) : [...this.tiles.keys()];
    order.forEach((track, i) => {
      const style = this.tiles.get(track).style;
      style.order = String(i);
      const alone = m.featured ? i === 0 : m.columns === 2 && i === order.length - 1 && i % 2 === 0;
      style.gridColumn = alone ? "1 / -1" : "";
    });
    const [width, height] = shown.length === 1 ? [shown[0]!.video.videoWidth, shown[0]!.video.videoHeight] : [m.width * 40, m.height * 40];
    const shape = (width / height).toFixed(2);
    if (shape === this.shape) return;
    this.shape = shape;
    player.sendAsyncMessage("PictureInPicture:Resize", { videoWidth: width, videoHeight: height });
  }

  private unfloat(): void {
    if (this.layout !== undefined) clearInterval(this.layout);
    this.layout = undefined;
    if (this.anchor) this.anchor.srcObject = null;
    this.anchor = undefined;
    this.tiles.clear();
    this.shape = "";
    this.empty = 0;
    this.held = false;
  }

  /**
   * Null outside a call. The site's own buttons when it shows them (what the other participants see), else what this
   * window sends; `video`: the page shows a video to float.
   */
  private state(): (CallState & { video: boolean }) | null {
    const capture = this.capture();
    if (!capture.any) return null;
    const video = this.videos().length > 0;
    const site = this.site();
    const shown = site?.buttons ? [...this.document.querySelectorAll(site.buttons)].filter((b: any) => b.checkVisibility()) : [];
    const on = (b: any) => b.getAttribute("data-is-muted") !== "true";
    return shown.length >= 2 ? { mic: on(shown[0]), camera: on(shown[1]), video } : { mic: capture.mic, camera: capture.camera, video };
  }

  /**
   * A known site: its own shortcut, as the user would press it (an event made here is trusted), so the site and the
   * other participants see the change. Any other site: Firefox mutes or unmutes what this window sends.
   */
  private press(which: "mic" | "camera"): void {
    const win = this.contentWindow as any;
    const p = platform();
    const site = this.site();
    // A site from the ressac.call.sites pref may name no key for this button: Firefox's own mute then.
    const k = site && callKey(site, which, p);
    if (!k) {
      const on = this.capture()[which];
      const topic = `getUserMedia:${on ? "mute" : "unmute"}${which === "mic" ? "Audio" : "Video"}`;
      return Services.obs.notifyObservers(null, topic, String(win.windowGlobalChild.innerWindowId));
    }
    const target = this.document.activeElement ?? this.document.body ?? this.document.documentElement;
    const init = callKeyInit(k, p);
    for (const type of ["keydown", "keyup"]) target.dispatchEvent(new win.KeyboardEvent(type, { ...init, bubbles: true, cancelable: true, composed: true, view: win }));
  }

  private unwatch(): void {
    if (this.watch !== undefined) clearInterval(this.watch);
    this.watch = undefined;
  }

  didDestroy(): void {
    this.unwatch();
    this.unfloat();
  }

  receiveMessage(msg: { name: string; data: any }): unknown {
    switch (msg.name) {
      // The tab is left: a call's videos float. Other pages keep theirs.
      case "call:leave":
        return void this.float();
      case "call:back":
        return this.back();
      // The tab is in the background: the call's state now (null outside a call), then each change.
      case "call:watch": {
        this.unwatch();
        this.more = Array.isArray(msg.data) ? msg.data : [];
        let last = JSON.stringify(this.state());
        this.watch = setInterval(() => {
          const now = JSON.stringify(this.state());
          if (now !== last) this.sendAsyncMessage("call:state", JSON.parse((last = now)));
        }, WATCH_MS);
        return JSON.parse(last);
      }
      case "call:unwatch":
        return this.unwatch();
      case "call:press": {
        if (msg.data === "mic" || msg.data === "camera") this.press(msg.data);
        return undefined;
      }
    }
    return undefined;
  }
}
