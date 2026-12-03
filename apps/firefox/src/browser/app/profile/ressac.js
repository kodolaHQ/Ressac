/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Ressac default prefs, included at the end of firefox.js.

// Firefox's defaults: no debugging socket can open, and no console runs code with the browser's own rights. The agent's
// DevTools client needs neither (an in-memory pipe, chrome/store/devtools.ts). A developer turns them on in about:config.
pref("devtools.chrome.enabled", false);
pref("devtools.debugger.remote-enabled", false);
pref("devtools.debugger.prompt-connection", true);

// macOS: no title bar, the sidebar goes up to the top of the window, with the window buttons in its first row.
// Linux and Windows keep the system's title bar: Firefox draws their window buttons in its tab strip, which Ressac hides.
#ifdef XP_MACOSX
pref("browser.tabs.inTitlebar", 1);
#else
pref("browser.tabs.inTitlebar", 0);
#endif

// No first-run screens.
pref("browser.shell.checkDefaultBrowser", false);
pref("browser.aboutwelcome.enabled", false);
pref("browser.startup.homepage_override.mstone", "ignore");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
pref("startup.homepage_override_url", "");
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("browser.migrate.showBookmarksToolbarAfterMigration", false);

// Updates (the packaged app only: dev builds carry a DisableAppUpdate policy, Marionette sets app.update.disabledForTesting).
// Empty: nothing is published at a fixed download address (the feed is invite-only); Ressac's update card carries the link.
pref("app.update.url.manual", "");
pref("app.update.url.details", "");
// Checked every 12 h (the replaced branding prefs carried it).
pref("app.update.interval", 43200);
// A staged update waits for the user's « Redémarrer maintenant », never a restart behind their back.
pref("app.update.noWindowAutoRestart.enabled", false);
// Firefox's own update UI hangs off its hidden app menu: its badge never shows, and its restart doorhanger waits
// the longest a timer allows (24.8 days, in seconds; above it setTimeout fires at once). Ressac shows its own card.
pref("app.update.promptWaitTime", 2147483);
pref("app.update.notifyDuringDownload", false);

// Our tabs have a single source of truth (ours): no Firefox start page, new-tab page, session restore or tab-close behaviour.
pref("browser.startup.page", 0);
pref("browser.startup.homepage", "about:blank");
pref("browser.newtabpage.enabled", false);
pref("browser.sessionstore.resume_from_crash", false);
pref("browser.sessionstore.max_tabs_undo", 0);
pref("browser.tabs.closeWindowWithLastTab", false);
pref("browser.tabs.warnOnClose", false);
pref("browser.ctrlTab.sortByRecentlyUsed", false);
pref("browser.sessionstore.max_windows_undo", 0);

// Firefox features that compete with Ressac's own (the menu items are hidden by chrome/window/firefox-items.ts):
// a second profile, Firefox's sidebar, split view, its AI chat panel.
pref("browser.profiles.enabled", false);
pref("sidebar.revamp", false);
pref("sidebar.visibility", "hide-sidebar");
pref("browser.tabs.splitView.enabled", false);
pref("browser.ml.chat.enabled", false);

// AMO and many sites look for the Firefox/ token in the user agent: nsHttpHandler appends Firefox/<version> when this is on.
pref("general.useragent.compatMode.firefox", true);

// Crash and error reports (chrome/store/telemetry.ts): on unless turned off; a sidebar card says so once (sent only once it is answered).
pref("ressac.telemetry.enabled", true);
pref("ressac.telemetry.noticeSeen", false);
// Firefox's crash reports (minidumps) can hold page data and are not scrubbed: only when the user turns them on.
pref("ressac.telemetry.crashReports", false);

// Typed address forms go to the encrypted passport (chrome/passport/form-capture.ts), never to Firefox's store, kept
// in clear (autofill-profiles.json). Off for a whole Mac, or a comma-separated list of hosts.
pref("extensions.formautofill.addresses.capture.enabled", false);
pref("ressac.passport.suggest", true);
pref("ressac.passport.suggestMuted", "");

// A <link rel=dns-prefetch> would reach the web through DNS past the request guard of agent pages (chrome/agent/page-guard.ts).
pref("network.dns.disablePrefetch", true);
// So would a <link rel=preconnect> or a speculative connection (DNS and TCP, no HTTP request to cancel).
pref("network.preconnect", false);
pref("network.http.speculative-parallel-limit", 0);

// macOS memory pressure (from « warn », which also gates the topic). 3: Firefox unloads its least recently used background
// tab (never the shown one, a call, a tab playing sound or in picture-in-picture, nor an essential unless « Économiser la mémoire »),
// one at a time while it lasts, then sends « memory-pressure » once none is left. Ressac unloads its local models and stops
// the agent's machine when unused at the first of either (chrome/window/tabs.ts). Release builds respond to nothing by default.
pref("browser.lowMemoryResponseMask", 3);
pref("browser.lowMemoryResponseOnWarn", true);
