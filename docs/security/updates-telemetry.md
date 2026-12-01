# Updates, telemetry and the local log

Part of [Ressac's security documentation](README.md). Limits: [Known limits › Tier 1](limits.md#updates-and-telemetry).

## Updates are signed

- Updates are signed with Ressac's own key. Its certificate is built into the app.
- An update must be newer than the running version. This is checked against the staged app's own version. An update that could not be staged is refused, and the DMG stays the way to update.
- The DMG is signed with a Developer ID and notarized.
- Publishing refuses an update that does not verify.
- The VM image and its tools are pinned by SHA-256.

## Telemetry

`apps/firefox/shared/telemetry.ts`, `apps/firefox/chrome/store/telemetry.ts`.

- Telemetry sends nothing until you answered its notice (or turned its switch on in Réglages).
- One switch turns it all off. It covers:
  - Ressac's own errors (addresses and the home path scrubbed);
  - Firefox's crash reports. These are minidumps, which can hold page data and are not scrubbed. Off by default, with their own switch in Réglages › Confidentialité;
  - one count per launch.

What exactly is sent is in the [known limits](limits.md#updates-and-telemetry).

## A local log of approval requests

`packages/kernel/src/mcp/asks.ts`. Every card the agent's session asks leaves one line in the data folder's `logs/asks.jsonl`, with its answer and delay. Capped near 1 MB, never sent.

- Each line holds: its kind, the rule that raised it, the tool, the site, and an address path with no query, fragment or id-like segment (none when the card shows a red line).
- No page text, typed text, value, label or token.
