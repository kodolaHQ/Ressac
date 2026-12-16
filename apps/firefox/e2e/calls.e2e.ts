import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { dispatch, state, waitFor } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import { inPage } from "./actors";
import type { Marionette } from "./marionette";
import { click, inUi, waitUi } from "./ui";

// A call page on a fake camera and microphone. ⌘D and ⌘E are its own shortcuts (as Meet's): they switch its tracks and
// note in the title whether the key was a trusted one.
const CALL = `<title>Appel</title><video id="v" autoplay playsinline width="640" height="360"></video><script>
const video = v;
navigator.mediaDevices.getUserMedia({ video: true, audio: true }).then((s) => {
  video.srcObject = new MediaStream(s.getVideoTracks());
  // Set once the video plays and was seen, after Firefox's own watch of it (an observer and an idle callback asked before
  // ours): before that, leaving the tab floats nothing.
  video.addEventListener("playing", () => new IntersectionObserver((e, o) => e.some((x) => x.isIntersecting) && (o.disconnect(), requestIdleCallback(() => (document.title = "Appel en cours")))).observe(video), { once: true });
  addEventListener("keydown", (e) => {
    // The system's main modifier: ⌘ on macOS, Ctrl on a PC (shared/call-sites.ts callKeyInit).
    const accel = navigator.platform.startsWith("Mac") ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const t = accel && e.key === "d" ? s.getAudioTracks()[0] : accel && e.key === "e" ? s.getVideoTracks()[0] : null;
    if (!t) return;
    t.enabled = !t.enabled;
    // As a real site: no camera, no video element.
    if (e.key === "e") t.enabled ? (document.body.prepend(video), video.play()) : video.remove();
    document.title = "touche " + e.key + " " + e.isTrusted;
  });
}, (e) => (document.title = "ERR " + e));
</script>`;

// A meeting: one flat colour per participant (a live track each), and the user's shared screen. `set(...)` lays them out
// again in place (a 0 width: the participant's camera is off).
const COLORS = ["#f00", "#0f0", "#00f", "#ff0"];
const MEETING = `<title>Réunion</title><style>body { margin: 0 } video { display: inline-block }</style><script>
const COLORS = ${JSON.stringify(COLORS)};
// What each participant films: changed, it shows whether the mosaic still plays.
const colors = [...COLORS];
const streamOf = (i) => {
  const c = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
  const g = c.getContext("2d");
  let n = 0;
  setInterval(() => { g.fillStyle = colors[i]; g.fillRect(0, 0, 320, 180); g.fillRect(n++ % 320, 0, 1, 1); }, 50);
  return c.captureStream(20);
};
const add = (stream) => document.body.appendChild(Object.assign(document.createElement("video"), { muted: true, autoplay: true, srcObject: stream }));
const set = (videos, ...widths) => videos.forEach((v, i) => widths[i] ? (v.style.cssText = "width:" + widths[i] + "px;height:" + widths[i] * 9 / 16 + "px", document.body.append(v), v.play()) : v.remove());
navigator.mediaDevices.getUserMedia({ video: true, audio: true }).then(async () => {
  const videos = COLORS.map((c, i) => add(streamOf(i)));
  set(videos, 160, 160, 160, 160);
  await Promise.all(videos.map((v) => v.play()));
  addEventListener("message", (e) => {
    if (Array.isArray(e.data)) return set(videos, ...e.data);
    // A camera off as Jitsi shows it: the video stays in the page, live and playing, under an avatar.
    if (e.data.hide) return Object.assign(videos[0].style, e.data.hide);
    // One participant's track ends; the others film something else.
    videos[e.data.stop].srcObject.getTracks()[0].stop();
    colors.reverse();
  });
  // The first click shares a tab (no macOS permission, unlike a screen), shown larger than anyone.
  addEventListener("click", async () => {
    const screen = add(await navigator.mediaDevices.getUserMedia({ video: { mediaSource: "browser", browserWindow: 0, scrollWithPage: false } }).catch((e) => (document.title = "ERR " + e)));
    screen.style.cssText = "width:600px;height:400px";
    await screen.play();
    document.title = "Écran partagé";
  }, { once: true });
  document.title = "Réunion en cours";
}).catch((e) => (document.title = "ERR " + e));
</script>`;

let server: Server;
let url: string;
let w: LaunchedRessac;
let m: Marionette;
beforeAll(async () => {
  server = createServer((req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(req.url === "/call" ? CALL : req.url === "/meeting" ? MEETING : "<title>Autre</title>autre")).listen(0);
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server?.close());
beforeEach(async () => {
  w = await launchRessac();
  m = w.marionette;
  await m.setContext("chrome");
  await waitFor(m, "return !!window.ressacWindow && gBrowser.tabs.some((t) => t.hasAttribute('ressac-parking'))", (v) => v === true);
  await m.execute(`Services.prefs.setBoolPref("media.navigator.streams.fake", true); Services.prefs.setBoolPref("media.navigator.permission.disabled", true);
    // Fake devices count as a capture only with this one.
    Services.prefs.setBoolPref("media.navigator.permission.fake", true);`);
});
afterEach(() => w?.close());

const open = async (path: string) => {
  const s = await dispatch(m, { type: "openTab", windowId: (await state(m)).windows[0]!.id, url: url + path, activate: true });
  return Object.values(s.tabs).find((t) => t.url === url + path)!.id;
};
const bar = () =>
  inUi<{ mic: string; camera: string } | null>(
    m,
    `const b = doc.querySelector('[data-testid="call-bar"]');
     return b ? { mic: b.querySelector('[data-testid="call-mic"]').getAttribute("aria-pressed"), camera: b.querySelector('[data-testid="call-camera"]').getAttribute("aria-pressed") } : null;`,
  );
const waitBar = (mic: string, camera: string) =>
  waitUi(m, `const b = doc.querySelector('[data-testid="call-bar"]'); return b?.querySelector('[data-testid="call-mic"]').getAttribute("aria-pressed") === arguments[0] && b.querySelector('[data-testid="call-camera"]').getAttribute("aria-pressed") === arguments[1];`, [mic, camera]);
const callTitle = (id: string, title: string) =>
  waitFor(m, `return gBrowser.tabs.find((t) => t.getAttribute("ressac-tab-id") === ${JSON.stringify(id)})?.linkedBrowser.contentTitle`, (v: string) => v === title);

it("leaving a call's tab floats its video and shows the call bar; its buttons mute what the tab sends; back to the call puts everything away", async () => {
  // A page without a call: nothing floats, no bar.
  await open("/other");
  const call = await open("/call");
  await callTitle(call, "Appel en cours");
  expect(await bar()).toBeNull();
  await open("/other2");
  await waitBar("true", "true");
  await waitFor(m, `return [...Services.wm.getEnumerator("Toolkit:PictureInPicture")].length`, (v: number) => v === 1);
  // An unknown site: Firefox mutes what the tab sends, and unmutes it.
  await click(m, '[data-testid="call-mic"]');
  await waitBar("false", "true");
  await click(m, '[data-testid="call-camera"]');
  await waitBar("false", "false");
  await click(m, '[data-testid="call-mic"]');
  await waitBar("true", "false");
  // Back to the call: its tab is shown, the bar and the floating video go.
  await click(m, '[data-testid="call-back"]');
  await waitFor(m, `return gBrowser.selectedTab.getAttribute("ressac-tab-id")`, (v: string) => v === call);
  await waitUi(m, `return !doc.querySelector('[data-testid="call-bar"]')`);
  await waitFor(m, `return [...Services.wm.getEnumerator("Toolkit:PictureInPicture")].length`, (v: number) => v === 0);
  expect((await state(m)).tabs[call]!.call).toBeUndefined();
});

it("on a known site the buttons press the site's own shortcut, as a trusted key, and show what the site then sends", async () => {
  const key = (k: string, code: number) => ({ key: k, code: "Key" + k.toUpperCase(), keyCode: code, meta: true });
  await m.execute(`Services.prefs.setStringPref("ressac.call.sites", arguments[0])`, [JSON.stringify([{ host: "^127\\.0\\.0\\.1$", mic: key("d", 68), camera: key("e", 69) }])]);
  const call = await open("/call");
  await callTitle(call, "Appel en cours");
  await open("/other");
  await waitBar("true", "true");
  await click(m, '[data-testid="call-mic"]');
  await waitBar("false", "true");
  await callTitle(call, "touche d true");
  await click(m, '[data-testid="call-camera"]');
  await waitBar("false", "false");
  await callTitle(call, "touche e true");
  // The site drops its video with the camera: the floating video goes, and comes back when the camera does.
  await waitFor(m, `return [...Services.wm.getEnumerator("Toolkit:PictureInPicture")].length`, (v: number) => v === 0);
  await click(m, '[data-testid="call-camera"]');
  await waitBar("false", "true");
  await waitFor(m, `return [...Services.wm.getEnumerator("Toolkit:PictureInPicture")].length`, (v: number) => v === 1);
});

it("a call that ends in the background takes its bar away", async () => {
  const call = await open("/call");
  await callTitle(call, "Appel en cours");
  await open("/other");
  await waitBar("true", "true");
  await dispatch(m, { type: "closeTab", id: call });
  await waitUi(m, `return !doc.querySelector('[data-testid="call-bar"]')`);
  await waitFor(m, `return [...Services.wm.getEnumerator("Toolkit:PictureInPicture")].length`, (v: number) => v === 0);
});

// What the floating window shows: the colour at each point (fractions of its width and height), and its shape.
const floating = (points: [number, number][]) =>
  m.execute<{ colors: string[]; ratio: number } | null>(
    `return (async () => {
       const player = Services.wm.getMostRecentWindow("Toolkit:PictureInPicture");
       const browser = player?.document.getElementById("browser");
       const page = browser?.browsingContext?.currentWindowGlobal;
       if (!page) return null;
       const image = await page.drawSnapshot(null, 1, "white");
       const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
       g.drawImage(image, 0, 0);
       const at = ([x, y]) => "#" + [...g.getImageData(x * image.width, y * image.height, 1, 1).data.slice(0, 3)].map((v) => Math.round(v / 17).toString(16)).join("");
       return { colors: arguments[0].map(at), ratio: player.innerWidth / player.innerHeight };
     })().catch(() => null);`,
    [points],
  );
const expectFloating = (points: [number, number][], colors: string[], ratio: number) =>
  expect.poll(() => floating(points), { timeout: 20_000, interval: 200 }).toEqual({ colors, ratio: expect.closeTo(ratio, 1) });
const players = `return [...Services.wm.getEnumerator("Toolkit:PictureInPicture")].length`;

it("a meeting floats as a mosaic of its participants, without the user's own screen, and follows what the page shows", async () => {
  const call = await open("/meeting");
  await callTitle(call, "Réunion en cours");
  await m.execute(
    `Services.prefs.setBoolPref("media.getusermedia.browser.enabled", true);
     const b = gBrowser.selectedBrowser.getBoundingClientRect();
     for (const type of ["mousedown", "mouseup"]) window.synthesizeMouseEvent(type, b.left + 20, b.top + b.height - 20, { button: 0, clickCount: 1 });`,
  );
  await callTitle(call, "Écran partagé");
  await open("/other");
  // Four equal videos: two by two.
  await expectFloating([[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]], COLORS, 16 / 9);
  // One turns their camera off: three are left, the last one alone on its row. The first to float left too: the window stays.
  await inPage(m, call, "window.postMessage([0, 160, 160, 160], '*')");
  await expectFloating([[0.25, 0.25], [0.75, 0.25], [0.5, 0.75]], COLORS.slice(1), 16 / 9);
  // The page enlarges one (the speaker, a shared screen): it is featured, the others under it.
  await inPage(m, call, "window.postMessage([0, 160, 640, 160], '*')");
  await expectFloating([[0.5, 0.4], [0.25, 0.9], [0.75, 0.9]], ["#00f", "#0f0", "#ff0"], 64 / 45);
  // Every camera off: the window goes, and comes back with the first video.
  await inPage(m, call, "window.postMessage([0, 0, 0, 0], '*')");
  await waitFor(m, players, (v: number) => v === 0);
  await inPage(m, call, "window.postMessage([160, 0, 0, 0], '*')");
  await expectFloating([[0.5, 0.5]], ["#f00"], 16 / 9);
  // Back to the call: the window goes.
  await click(m, '[data-testid="call-back"]');
  await waitFor(m, players, (v: number) => v === 0);
});

it("a floating window the user closes stays closed until the call is shown again", async () => {
  const call = await open("/meeting");
  await callTitle(call, "Réunion en cours");
  const other = await open("/other");
  await expectFloating([[0.25, 0.25]], ["#f00"], 16 / 9);
  await m.execute(`Services.wm.getMostRecentWindow("Toolkit:PictureInPicture").document.getElementById("close").click()`);
  await waitFor(m, players, (v: number) => v === 0);
  // A participant's camera goes off and on, which would float again: not after the user's close.
  await inPage(m, call, "window.postMessage([0, 0, 0, 0], '*')");
  await new Promise((r) => setTimeout(r, 1500)); // two readings of the call's state, 500 ms apart
  await inPage(m, call, "window.postMessage([160, 160, 160, 160], '*')");
  await new Promise((r) => setTimeout(r, 4000)); // the last of the tries to float (2.5 s) after a reading
  expect(await m.execute(players)).toBe(0);
  // Shown, then left again.
  await dispatch(m, { type: "activateTab", id: call });
  await dispatch(m, { type: "activateTab", id: other });
  await waitFor(m, players, (v: number) => v === 1);
});

it("a participant whose camera stops leaves the mosaic, and the others keep moving", async () => {
  const call = await open("/meeting");
  await callTitle(call, "Réunion en cours");
  await open("/other");
  await expectFloating([[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]], COLORS, 16 / 9);
  // The first one's: the one Firefox's player follows.
  await inPage(m, call, "window.postMessage({ stop: 0 }, '*')");
  await expectFloating([[0.25, 0.25], [0.75, 0.25], [0.5, 0.75]], ["#00f", "#0f0", "#f00"], 16 / 9);
});

it("a participant the page hides without removing their video leaves the mosaic, and comes back", async () => {
  const call = await open("/meeting");
  await callTitle(call, "Réunion en cours");
  await open("/other");
  const corners: [number, number][] = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
  await expectFloating(corners, COLORS, 16 / 9);
  for (const [hidden, shown] of [[{ visibility: "hidden" }, { visibility: "" }], [{ opacity: "0" }, { opacity: "" }]]) {
    await inPage(m, call, `window.postMessage({ hide: ${JSON.stringify(hidden)} }, '*')`);
    await expectFloating([[0.25, 0.25], [0.75, 0.25], [0.5, 0.75]], COLORS.slice(1), 16 / 9);
    await inPage(m, call, `window.postMessage({ hide: ${JSON.stringify(shown)} }, '*')`);
    await expect.poll(() => floating(corners), { timeout: 20_000, interval: 200 }).toMatchObject({ colors: expect.arrayContaining(COLORS) });
  }
});

it("a video the user floats themselves stays the only floating window", async () => {
  const call = await open("/meeting");
  await callTitle(call, "Réunion en cours");
  await m.execute(`gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.getActor("PictureInPictureLauncher").sendAsyncMessage("PictureInPicture:KeyToggle")`);
  await expectFloating([[0.25, 0.25]], ["#f00"], 16 / 9);
  await open("/other");
  await waitBar("true", "true");
  await new Promise((r) => setTimeout(r, 1000)); // the first try to float, at the tab switch
  // A change of the call's state, which asks to float again.
  await click(m, '[data-testid="call-mic"]');
  await waitBar("false", "true");
  await new Promise((r) => setTimeout(r, 4000)); // the last of the tries (2.5 s)
  expect(await m.execute(players)).toBe(1);
});

it("coming back to the call while its window opens closes it", async () => {
  const call = await open("/meeting");
  await callTitle(call, "Réunion en cours");
  const other = await open("/other");
  await waitFor(m, players, (v: number) => v === 1);
  await dispatch(m, { type: "activateTab", id: call });
  await waitFor(m, players, (v: number) => v === 0);
  // Back as soon as the window exists, before Firefox has tied it to the tab.
  await m.execute(
    `return (async () => {
     window.__opened = 0;
     const store = await ChromeUtils.importESModule("chrome://browser/content/ressac/store.sys.mjs").ready;
     const back = (win, topic) => {
       if (topic !== "domwindowopened") return;
       Services.ww.unregisterNotification(back);
       // Not inside the tab switch that opened it.
       setTimeout(() => {
         window.__opened++;
         store.dispatch({ type: "activateTab", id: arguments[0] });
       });
     };
     Services.ww.registerNotification(back);
     })();`,
    [call],
  );
  await dispatch(m, { type: "activateTab", id: other });
  await waitFor(m, "return window.__opened", (v: number) => v === 1);
  await waitFor(m, `return gBrowser.selectedTab.getAttribute("ressac-tab-id")`, (v: string) => v === call);
  await waitFor(m, players, (v: number) => v === 0);
  await new Promise((r) => setTimeout(r, 3000)); // past the last of the tries (2.5 s)
  expect(await m.execute(players)).toBe(0);
});

it("a mosaic the user pauses stays paused when a participant's camera stops, until they play it again", async () => {
  const call = await open("/meeting");
  await callTitle(call, "Réunion en cours");
  await open("/other");
  const corners: [number, number][] = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
  await expectFloating(corners, COLORS, 16 / 9);
  const playPause = `Services.wm.getMostRecentWindow("Toolkit:PictureInPicture").document.getElementById("playpause").click()`;
  await m.execute(playPause);
  await waitFor(m, `return Services.wm.getMostRecentWindow("Toolkit:PictureInPicture").document.getElementById("controls").classList.contains("playing")`, (v: boolean) => v === false);
  await inPage(m, call, "window.postMessage({ stop: 0 }, '*')");
  const three: [number, number][] = [[0.25, 0.25], [0.75, 0.25], [0.5, 0.75]];
  // Laid out again without the one who left, still on the pictures of the pause.
  await expectFloating(three, COLORS.slice(1), 16 / 9);
  await new Promise((r) => setTimeout(r, 1500)); // three more readings of the page, 500 ms apart
  await expectFloating(three, COLORS.slice(1), 16 / 9);
  await m.execute(playPause);
  await expectFloating(three, ["#00f", "#0f0", "#f00"], 16 / 9);
});
