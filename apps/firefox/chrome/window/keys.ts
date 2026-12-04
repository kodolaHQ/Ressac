import type { Panel, ShortcutAction } from "../../shared/api";
import { effectiveBindings, logicalKeys, SHORTCUT_IDS, SHORTCUTS, type Bindings } from "../../shared/shortcuts";
import { platform, type Platform } from "../../shared/platform";

export type Shortcut =
  | { type: "shortcut"; r: Extract<ShortcutAction, "command" | "address" | "closeTab" | "jumpTab" | `settings:${string}`> }
  | { type: "reopen" }
  | { type: "nth"; n: number }
  | { type: "space"; n: number }
  | { type: "navigate"; c: "back" | "forward" | "reload" | "reloadHard" }
  | { type: "cycle"; delta: 1 | -1 }
  /** The vim mode's J / K and gs / gS (vim-actor.ts): the next / previous tab of the sidebar, the next / previous space. */
  | { type: "neighbour"; delta: 1 | -1 }
  | { type: "nextSpace"; delta: 1 | -1 }
  /** ⌘J: the agent panel (menu item « Panneau agent »). */
  | { type: "agent" }
  /** ⇧⌘S: the sidebar's compact mode (menu item « Mode compact »). */
  | { type: "compact" }
  /** ⌘Y, ⇧⌘J: a UI panel (menu items « Historique » and « Téléchargements »). */
  | { type: "panel"; p: Panel }
  /** ⌘N, ⇧⌘W: a Ressac window, through Firefox's own window opening and closing (the window registry binds them). */
  | { type: "window" }
  | { type: "closeWindow" }
  /** ⇧⌘A: the Applications page (menu item « Applications »), not Firefox's add-ons. */
  | { type: "apps" }
  /** ⌘, (menu item « Réglages »): the Settings page, not Firefox's about:preferences. */
  | { type: "settings" }
  /** ⇧⌘D: the design mode of the window in front (menu item « Mode design »), not Firefox's « bookmark all tabs ». */
  | { type: "design" }
  /** Firefox's next/previous tab keys walk every XUL tab, other spaces' too: consumed, nothing done. */
  | { type: "ignore" };

type Keys = { key: string; code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; target?: EventTarget | null };

/**
 * Ressac's menu accelerators, the fixed ones and `bindings`. Digits are read on the physical key: ⌘1 types “&” in AZERTY.
 * macOS: ⌘ is Meta. A PC (Linux, Windows): Ctrl is the main modifier (Ctrl+T, Ctrl+1–9, Ctrl+Tab), Alt+1–9 picks a space.
 */
export function shortcutFor(e: Keys, bindings: Bindings, p: Platform = platform()): Shortcut | null {
  return p === "mac" ? macShortcut(e, bindings) : pcShortcut(e, bindings, p);
}

function bound(e: Keys, bindings: Bindings): Shortcut | null {
  const key = e.key.toLowerCase();
  const id = SHORTCUT_IDS.find((i) => {
    const b = bindings[i];
    return (b.key.startsWith("Digit") ? b.key === e.code : b.key === key) && b.shift === e.shiftKey && b.alt === e.altKey && b.ctrl === e.ctrlKey && b.meta === e.metaKey;
  });
  return id ? SHORTCUTS[id].run : null;
}

/** A PC: the physical keys. Super (the Windows key) is the desktop's: never ours. */
function pcShortcut(e: Keys, bindings: Bindings, p: Platform): Shortcut | null {
  if (e.metaKey) return null;
  // Firefox's next/previous tab (Ctrl+PageUp/PageDown) and tab moves (Ctrl+Shift+PageUp/PageDown) walk every XUL tab.
  if (e.ctrlKey && !e.altKey && (e.key === "PageUp" || e.key === "PageDown")) return { type: "ignore" };
  const digit = !e.shiftKey && /^Digit([1-9])$/.exec(e.code)?.[1];
  if (e.ctrlKey && !e.altKey && e.key === "Tab") return { type: "cycle", delta: e.shiftKey ? -1 : 1 };
  if (digit && e.altKey && !e.ctrlKey) return { type: "space", n: Number(digit) };
  if (digit && e.ctrlKey && !e.altKey) return { type: "nth", n: Number(digit) };
  if (!e.ctrlKey) return null;
  const s = bound(logicalKeys(e, p), bindings);
  // A terminal's own keys (Ctrl+W deletes a word, Ctrl+R searches the history): plain Ctrl+letter stays with it, as in
  // Linux terminals, which take the app's with Shift. Only leaving it stays Ressac's, as in VS Code: the agent panel
  // and a new window (Ctrl+J and Ctrl+N only repeat Enter and ↓ there). ⌘ never reaches a terminal on macOS.
  if (s && s.type !== "agent" && s.type !== "window" && !e.shiftKey && !e.altKey && /^[a-z]$/i.test(e.key) && (e.target as Element | null)?.closest?.(".xterm")) return null;
  return s;
}

function macShortcut(e: Keys, bindings: Bindings): Shortcut | null {
  // ShortcutUtils' PREVIOUS_TAB/NEXT_TAB (and ⌃⇧PageUp/PageDown, which move the tab) on macOS.
  if (
    (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "PageUp" || e.key === "PageDown")) ||
    (e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey && e.key.startsWith("Arrow")) ||
    (e.metaKey && !e.altKey && !e.ctrlKey && (e.key === "{" || e.key === "}"))
  )
    return { type: "ignore" };
  if (e.altKey && !e.metaKey && !e.ctrlKey) return null;
  const digit = !e.shiftKey && !e.altKey && !(e.metaKey && e.ctrlKey) && /^Digit([1-9])$/.exec(e.code)?.[1];
  if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") return { type: "cycle", delta: e.shiftKey ? -1 : 1 };
  if (digit && e.ctrlKey) return { type: "space", n: Number(digit) };
  if (digit && e.metaKey) return { type: "nth", n: Number(digit) };
  if (!e.metaKey && !e.ctrlKey) return null;
  return bound(e, bindings);
}

/** For windows that have no store at hand: the bindings from the store's state at each keydown, the defaults until it is ready. */
export function liveBindings(): () => Bindings {
  let store: import("../store").RessacStore | undefined;
  void ChromeUtils.importESModule("chrome://browser/content/ressac/store.sys.mjs").ready.then((s: import("../store").RessacStore) => (store = s));
  return () => effectiveBindings(store?.state.settings.shortcuts ?? {});
}

/** Firefox's <key>s for the same keys, disabled so that only ours act (⇧⌘T is the restore key, not History:UndoCloseTab). */
export const FIREFOX_KEYS = [
  "key_newNavigatorTab",
  "focusURLBar",
  "key_close",
  "key_newNavigator",
  "key_closeWindow",
  "key_restoreLastClosedTabOrWindowOrSession",
  "goBackKb2",
  "goForwardKb2",
  "key_reload",
  "key_reload_skip_cache",
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `key_selectTab${n}`),
  "key_selectLastTab",
  // ⌘J: Downloads in Firefox.
  "key_openDownloads",
  // ⌘Y, ⇧⌘H (no command: disabling its command is not enough) and ⇧⌘O: Places' library and history sidebar.
  "showAllHistoryKb",
  "key_gotoHistory",
  "manBookmarkKb",
  // ⇧⌘S: Firefox's screenshot.
  "key_screenshot",
  // ⇧⌘A: Firefox's add-ons manager.
  "key_openAddons",
  // ⇧⌘D: Firefox's « bookmark all tabs ».
  "bookmarkAllTabsKb",
  // ⌘D, ⇧⌘B, ⌘B: Firefox's bookmarks (Ressac has pinned tabs and essentials).
  "addBookmarkAsKb",
  "viewBookmarksToolbarKb",
  "viewBookmarksSidebarKb",
  // Firefox's own sidebar and its AI chat panel.
  "viewOpenTabsSidebarKb",
  "viewGenaiChatSidebarKb",
  "toggleSidebarKb",
  // ⌥Home: Firefox's home page (about:blank), not Ressac's.
  "goHome",
];

/**
 * Firefox's <command>s (and macOS menu items) that open or close tabs and windows behind the store's back: disabling a
 * <key> leaves the native menu bar running them. ⌘T, ⌘W and ⇧⌘T keep working through shortcutFor. New Window and Close
 * Window stay: a new full window becomes a Ressac window (the window registry), a closed one leaves it.
 */
export const FIREFOX_COMMANDS = [
  "cmd_newNavigatorTab",
  "cmd_newNavigatorTabNoEvent",
  "Browser:NewUserContextTab",
  "Tools:PrivateBrowsing",
  "Tools:AIWindow",
  "Tools:ClassicWindow",
  "cmd_close",
  "History:UndoCloseTab",
  "History:UndoCloseWindow",
  "History:RestoreLastClosedTabOrWindowOrSession",
  // The native menu items for history, bookmarks and downloads (all open Places' library window).
  "Browser:ShowAllHistory",
  "Browser:ShowAllBookmarks",
  "Tools:Downloads",
  // ⇧⌘⌫ (key_sanitize_mac) and History > Clear Recent History: Firefox's sanitize dialog.
  "Tools:Sanitize",
  // Tools > Take Screenshot: its menu item keeps the ⇧⌘S of compact mode.
  "Browser:Screenshot",
  // Bookmarks > Bookmark All Tabs: its menu item keeps the ⇧⌘D of the design mode.
  "Browser:BookmarkAllTabs",
  "Browser:AddBookmarkAs",
  "Browser:SearchBookmarks",
  // Firefox's session restore and import compete with Ressac's own.
  "Browser:RestoreLastSession",
  "cmd_file_importFromAnotherBrowser",
  // Customize mode works on a toolbox Ressac hides.
  "cmd_CustomizeToolbars",
  // The keys of menu items firefox-items.ts hides: ⌘I Page Info, ⇧Esc about:processes, ⌥⌘R the developer restart
  // (built after delayed startup: main windows only), about:pdf, Firefox's address bar searches.
  "View:PageInfo",
  "View:AboutProcesses",
  "cmd_quickRestart",
  "cmd_editPDF",
  "Browser:SearchTabs",
  "History:SearchHistory",
];
