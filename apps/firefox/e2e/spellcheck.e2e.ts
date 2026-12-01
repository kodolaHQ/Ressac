import { afterEach, describe, expect, it } from "vitest";
import { dispatch, state, waitFor, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, inUi, waitUi } from "./ui";

// Réglages › Général › « Correction orthographique » (chrome/store/spellcheck.ts): the French dictionary shipped in the
// build, checked by default on a French Mac (launchRessac's RESSAC_TEST_MAC_LANGUAGES is fr-FR), on and off live.

const B = "gBrowser.selectedBrowser";
const NAVIGABLES = "chrome://remote/content/shared/NavigableManager.sys.mjs";
const ENGINE = 'Cc["@mozilla.org/spellchecker/engine;1"].getService(Ci.mozISpellCheckingEngine)';
const PAGE = '<!doctype html><meta charset="utf-8"><title>Champ</title><textarea id="t" rows="4" cols="40"></textarea>';

let w: LaunchedRessac | undefined;
let m: Marionette;
let server: Awaited<ReturnType<typeof startServer>> | undefined;
afterEach(async () => {
  await w?.close();
  await server?.close();
  w = server = undefined;
});

/** Runs `fn` with Marionette in the selected tab's content, then back to the chrome window. */
async function inTab<T>(fn: () => Promise<T>): Promise<T> {
  const main = (await m.command<{ value: string }>("WebDriver:GetWindowHandle")).value;
  const handle = await m.execute<string>(`return ChromeUtils.importESModule("${NAVIGABLES}").NavigableManager.getIdForBrowser(${B});`);
  await m.command("WebDriver:SwitchToWindow", { handle, focus: false });
  await m.setContext("content");
  try {
    return await fn();
  } finally {
    await m.setContext("chrome");
    await m.command("WebDriver:SwitchToWindow", { handle: main, focus: false });
  }
}

/** The words the field's inline spellchecker marks (its SELECTION_SPELLCHECK ranges), read with system rights. */
const marked = () =>
  inTab(async () =>
    (
      await m.command<{ value: string[] }>("WebDriver:ExecuteScript", {
        script: `const s = document.getElementById("t").editor.selectionController.getSelection(2);
          return Array.from({ length: s.rangeCount }, (_, i) => s.getRangeAt(i).toString()).sort();`,
        args: [],
        sandbox: "system",
      })
    ).value,
  );

const checkbox = (lang: string) => `[data-testid="settings-spellcheck-${lang}"]`;
const checked = () => inUi<boolean[]>(m, "return [arguments[0], arguments[1]].map((s) => doc.querySelector(s)?.checked)", [checkbox("fr"), checkbox("en-US")]);
const dictionaries = () => m.execute<string[]>(`return ${ENGINE}.getDictionaryList().sort()`);

async function openSettings(): Promise<void> {
  await click(m, '[data-testid="settings-button"]');
  await waitUi(m, "return !!doc.querySelector(arguments[0])", [checkbox("fr")]);
}

/** Real key events in the page's field. */
const type = (text: string) =>
  inTab(async () => {
    const el = Object.values((await m.command<{ value: Record<string, string> }>("WebDriver:FindElement", { using: "css selector", value: "#t" })).value)[0]!;
    await m.command("WebDriver:ElementSendKeys", { id: el, text });
  });

async function openPage(url: string): Promise<void> {
  const before = new Set(Object.keys((await state(m)).tabs));
  const s = await dispatch(m, { type: "openTab", windowId: (await state(m)).windows[0]!.id, url });
  const id = Object.keys(s.tabs).find((x) => !before.has(x))!;
  await dispatch(m, { type: "activateTab", id });
  await waitFor(m, `return ${B}.currentURI.spec === ${JSON.stringify(url)} && !${B}.webProgress.isLoadingDocument`, (v) => v === true, 15_000);
}

describe("Spellcheck languages", () => {
  it("French by default on a French Mac; a French field is checked in French, and no longer once unchecked", async () => {
    server = await startServer({ routes: { "/champ": (_req, res) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE) } });
    w = await launchRessac();
    m = w.marionette;
    await m.setContext("chrome");
    await waitReady(m);

    await openSettings();
    expect(await checked()).toEqual([true, true]);
    expect(await dictionaries()).toEqual(["en-US", "fr"]);
    expect(await m.execute(`return Services.prefs.getCharPref("spellchecker.dictionary")`)).toBe("fr,en-US");
    // Off, then on again: the dictionary leaves and comes back, live.
    await click(m, checkbox("fr"));
    await expect.poll(dictionaries).toEqual(["en-US"]);
    expect(await m.execute(`return Services.prefs.getCharPref("spellchecker.dictionary")`)).toBe("en-US");
    await click(m, checkbox("fr"));
    await expect.poll(dictionaries).toEqual(["en-US", "fr"]);
    expect(await m.execute(`return Services.prefs.getCharPref("spellchecker.dictionary")`)).toBe("fr,en-US");

    await openPage(`${server.url}/champ`);
    // The trailing space ends the last word: the spellchecker skips the word being typed.
    await type("fenêtre maisonn ");
    // A correct French word is not marked (English alone marks « fenêtre », below), a misspelled one is. Words are
    // checked in order, so « fenêtre » is settled once « maisonn » is marked.
    await expect.poll(marked, { timeout: 15_000 }).toEqual(["maisonn"]);

    await openSettings();
    await click(m, checkbox("fr"));
    expect(await checked()).toEqual([false, true]);
    await expect.poll(dictionaries).toEqual(["en-US"]);
    // A field already open keeps no dictionary once one of its own is removed (Firefox's engine): a page opened after
    // the change is checked in English only, the French word marked too.
    await openPage(`${server.url}/champ?2`);
    await type("fenêtre maisonn ");
    await expect.poll(marked, { timeout: 15_000 }).toEqual(["fenêtre", "maisonn"]);
  });
});
