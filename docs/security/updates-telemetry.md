# Updates, telemetry and the local log

Part of [Ressac's security documentation](README.md). Limits: [Known limits › Tier 1](limits.md#updates-and-telemetry).

The updates below are the macOS ones. [On Linux](#the-linux-appimage-is-not-signed) the AppImage is not signed.

## Updates are signed

- Updates are signed with Ressac's own key. Its certificate is built into the app.
- An update must be newer than the running version. This is checked against the staged app's own version. An update that could not be staged is refused, and the DMG stays the way to update (`apps/firefox/chrome/store/updates.ts`).
- An update downloaded but not yet checked when Ressac quits is dropped at quit (`apps/firefox/chrome/store/updates.ts`), and downloads again at the next check.
- The version signed inside an update archive is the Firefox engine's, not Ressac's. Firefox's updater accepts any signed Ressac archive built on the same engine. So « newer » is checked by Ressac's own code once the update is staged, against the staged app's own version (signed inside the archive).
- An update that could not be staged has no staged app to read. So it is refused, rather than judged by the feed's unsigned version. À propos then shows the failure and the DMG link.
- The DMG is signed with a Developer ID and notarized.
- Publishing refuses an update that does not verify.
- The VM image and its tools are pinned by SHA-256.

## The Linux AppImage is not signed

The Linux AppImage (alpha) carries no signature, and Firefox's updater cannot run in it: its update lock lives in the install folder, read-only in an AppImage (`apps/firefox/scripts/package-appimage.sh`). So none of the above applies on Linux:

- The AppImage names its `.zsync` file on Ressac's update server. AppImageUpdate, Gear Lever or AppImageLauncher read it over TLS, download the new AppImage and check it against the `.zsync`'s hashes. That proves the file arrived whole, not who made it, nor that it is newer.
- Publishing refuses a version older than the live one, but nothing on your computer checks it.
- Without one of those tools, Ressac does not update.
- GitHub shows each release file's SHA-256 next to it on the release page.

Limits: [Known limits › Linux](limits.md#linux-alpha).

## Telemetry

`apps/firefox/shared/telemetry.ts`, `apps/firefox/chrome/store/telemetry.ts`.

- Telemetry sends nothing until you answered its notice (or turned its switch on in Réglages).
- One switch turns it all off. It covers:
  - Ressac's own errors (addresses and the home path scrubbed);
  - Firefox's crash reports. These are minidumps, which can hold page data and are not scrubbed. Off by default, with their own switch in Réglages › Confidentialité;
  - one count per launch.

### What is sent

Limits: [Known limits](limits.md#updates-and-telemetry).

- For an error: the error's type, message (300 characters, scrubbed) and stack (50 frames), the release and a source tag.
- For a launch that ended abruptly (`AbruptExit`, sent at the next launch), also our own counts and kinds as tags: the previous version, small Mac and memory-saving flags, minutes up, the phase and seconds since the last wake and memory pressure, tab and process counts, and macOS's verdict (memory kill and its reason, crash or hang).
- To find that verdict, the next launch reads crash reports, only while sending reports is on (Réglages › Confidentialité, not the separate crash-report switch). It reads at most the 20 newest `JetsamEvent-*` reports and the 20 newest of Ressac's own written since the previous launch, in `/Library/Logs/DiagnosticReports` and `~/Library/Logs/DiagnosticReports`. Nothing from them is sent but the verdict.
- For the count: its session id, install id, times, status and error count. The install id is random, kept until you turn the switch off.
- No IP address.

## A local log of approval requests

`packages/kernel/src/mcp/asks.ts`. Every card the agent's session asks leaves one line in the data folder's `logs/asks.jsonl`, with its answer and delay. Capped near 1 MB, never sent.

- Each line holds: its kind, the rule that raised it, the tool, the site, and an address path with no query, fragment or id-like segment (none when the card shows a red line).
- No page text, typed text, value, label or token.
