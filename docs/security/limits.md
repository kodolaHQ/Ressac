# Known limits

Part of [Ressac's security documentation](README.md).

Some known limits are marked with `shortcut:` comments in the code (for example custom-scheme navigations, preconnects and WebRTC in invisible reads). The others are below, sorted by usage level:

- [Tier 1: Navigateur](#tier-1-navigateur): what applies with AI off.
- [Tier 2: IA](#tier-2-ia): what AI adds (the agent in Navigateur, masking, the passport, « Cacher pour l'agent », widgets without agent code).
- [Tier 3: Labo](#tier-3-labo-experimental): what the lab adds.

The limits of a lower tier apply in the tiers above it.

A way around one of the protections is a vulnerability, even when it needs a crafted page. How these protections were tested, and what is not tested yet: [docs/security-testing.md](../security-testing.md).

**Contents**

- Tier 1: [Mots de passe](#mots-de-passe) · [Extension quarantine](#extension-quarantine) · [Updates and telemetry](#updates-and-telemetry)
- Tier 2: [The agent's tools and files](#the-agents-tools-and-files) · [Outflow rules](#outflow-rules) · [The writer](#the-writer-sorting-and-summaries) · [Masking](#masking) · [The passport](#the-passport) · [Cacher pour l'agent and the marks](#cacher-pour-lagent-and-the-marks) · [The chat](#the-chat)
- [Tier 3: Labo](#tier-3-labo-experimental)

## Tier 1: Navigateur

### Mots de passe

See [passwords.md](passwords.md).

- **Clipboard, 60 s.** A copied password stays on the clipboard for up to 60 s. Any app that reads the clipboard in that time can read it. Sleep, a locked screen (seen only while the Touch ID token lives) and quitting clear it at once. Ressac killed or crashing within those 60 s leaves it there.
- **No Touch ID to list.** Sites and usernames are listed without Touch ID, as Firefox's own `about:logins` shows them. « Copier l'identifiant » needs none.
- **One store for all spaces.** Saved logins belong to the Firefox profile: they are common to all your spaces.
- **No primary password.** A Firefox primary password is not supported. With one set, the section reads nothing and manages nothing (reading would bring up Firefox's prompt). Ressac never sets one.
- **No login password, no reveal.** Touch ID is asked at every password reveal. On a Mac with no login password it is refused, and a sidebar notice says why.

### Extension quarantine

See [extensions.md](extensions.md).

- **Per host.** A sensitive page known only by its path, on a host that is not listed, is not quarantined: your extensions run there. Sub-domains of a listed host are covered.
- **Privileged extensions** (Mozilla-signed system ones) are never quarantined: they run on sensitive sites.
- **declarativeNetRequest.** On a quarantined site an extension can still block a request, or upgrade it to https, with `declarativeNetRequest` rules. Those need no host right, as on any site. It reads nothing that way. Its redirections and header changes need the host rights it lost there. Exception: a frame that a quarantined page opens on another site (Firefox does not check the initiator of a navigation).
- **History, tabs and screenshots.** An extension with `history` or `tabs` still lists your visits to quarantined sites, and the addresses and titles of their tabs. A screenshot is not refused for a page that shows a quarantined site in a frame, in Reader View (`about:reader`), or as `view-source:`.
- **`document.cookie` on a sibling.** On a non-quarantined sibling (www.google.com), a content script still reads, through `document.cookie`, the shared domain cookies (`.google.com`) that are not HttpOnly. Only the HttpOnly ones and the request headers are kept from it. A declarativeNetRequest `modifyHeaders` rule there can still set or remove those cookie headers (it reads nothing).
- **Same-name cookie.** In a request to a non-quarantined sibling (www.google.com), a cookie that shares its name with a quarantined site's cookie is hidden too, and kept as it was.
- **Proxy extensions.** A `proxy` extension still sees the address of every request of a quarantined site, and routes its traffic. It sees `proxy.onRequest` with its headers but no cookie: the proxy is chosen before cookies are added to a request (measured in `e2e/extension-quarantine.e2e.ts`). Why it stays: Firefox exempts proxies from these checks, and dropping them there would take those sites out of your VPN.

### Updates and telemetry

See [updates-telemetry.md](updates-telemetry.md).

**Update version check.**

- The version signed inside an update archive is the Firefox engine's, not Ressac's. Firefox's updater accepts any signed Ressac archive built on the same engine.
- « Newer » is checked by Ressac's own code once the update is staged, against the staged app's own version (signed inside the archive).
- An update that could not be staged has no staged app to read. So it is refused, rather than judged by the feed's unsigned version (`apps/firefox/chrome/store/updates.ts`). À propos then shows the failure and the DMG link. A user whose staging always fails therefore only updates through the DMG.
- Not yet fixed: signing the feed entries with a separate key, checked before the download (which would also cover the crash case below), is parked.
- An update downloaded but not yet checked when Ressac quits is now dropped at quit (`apps/firefox/chrome/store/updates.ts`), and downloads again at the next check. A crash or forced quit skips this: such an update is still applied at the next launch.

**What telemetry sends.**

- The launch count carries a random install id, kept until you turn the switch off. So launches of the same install can be linked. Error reports carry none.
- For an error: the error's type, message (300 characters, scrubbed) and stack (50 frames), the release and a source tag.
- For a launch that ended abruptly (`AbruptExit`, sent at the next launch), also our own counts and kinds as tags: the previous version, small Mac and memory-saving flags, minutes up, the phase and seconds since the last wake and memory pressure, tab and process counts, and macOS's verdict (memory kill and its reason, crash or hang).
- To find that verdict, the next launch reads crash reports, only while sending reports is on (Réglages › Confidentialité, not the separate crash-report switch). It reads at most the 20 newest `JetsamEvent-*` reports and the 20 newest of Ressac's own written since the previous launch, in `/Library/Logs/DiagnosticReports` and `~/Library/Logs/DiagnosticReports`. Nothing from them is sent but the verdict.
- For the count: its session id, install id, times, status and error count.
- No IP address.

**Build from source.** Without the signing settings, a DMG built from source is only ad hoc signed.

## Tier 2: IA

### The agent's tools and files

See [agent.md](agent.md#two-modes-navigateur-and-atelier).

**Claude in Navigateur.**

- Claude keeps only `Read`, `Glob`, `Grep`, `Write`, `Edit` and `AskUserQuestion` among its own tools (`--tools`, an allowlist; `Bash` and `launch_app` are also denied by name), plus the `ressac` MCP tools. `AskUserQuestion` runs nothing: the chat answers it with a question card, the terminal with Claude Code's own prompt.
- It still writes any file of the workspace, except `actions/`, `sites/` and `components/`, which are mounted read-only in Navigateur. That is how it builds widgets.
- Measured on Claude Code 2.1.325 (2026-11-25), from the tool list sent to the model and by calling the other tools through a fake model: `Bash`, `Monitor`, `Workflow` and `launch_app` are refused; `Write` works.
- Before this allowlist, the list was a denylist. It also held `Agent`, `Workflow`, `CronCreate`, `ScheduleWakeup`, `EnterWorktree`, `NotebookEdit`, `Skill`, `SendMessage` and, depending on the session, `PushNotification` and `DesignSync`. No tool that runs a command (`Monitor` appears only with `Bash`; `REPL` and `PowerShell` never did).

**Pins and re-measures.** Both CLIs are pinned, so a later release reaches you only with a Ressac update. A unit test fails on any pin bump until the tool lists are measured again on the new version (`TOOLS_MEASURED_ON` in `packages/kernel/src/kernel.ts`, `apps/firefox/test/agent-pins.test.ts`). An allowlisted tool that a release makes able to run something is caught at that re-measure, not by the allowlist.

**Codex in Navigateur: a denylist.**

- Codex has no such allowlist. In Navigateur it is a denylist: the writer's inert set (`shell_tool`, `unified_exec`, `browser_use`, `browser_use_external`, `in_app_browser`, `image_generation`, `tool_suggest`, `skill_search`, apps and plugins), except `view_image` (a design-mode remark's capture) and `sleep` (it runs nothing).
- So a tool that a later Codex release adds is on until that re-measure (a pin bump fails a unit test until the lists are measured again).
- The wider list was tried on a real Codex session with a ChatGPT account on 2026-11-29: no shell, browser or apps tool was left.
- Measured on Codex 0.169.0 (2026-11-25, same way, with `--disable shell_tool` alone), it keeps `apply_patch`, `view_image`, its goals, MCP resources, sub-agents, `sleep` and `exec`. `exec` is a JavaScript isolate with no Node, file system or network, whose nested tools no longer include `exec_command` or `write_stdin`.

**Logins not checked yet.** Codex's ChatGPT login was tried on a real session on 2026-11-29. Not checked yet: whether its token refresh (every 10 days) keeps working, and the hosts the lock keeps for Claude's token refresh (`platform.claude.com`) and Codex's sign-in (`chatgpt.com`, `auth.openai.com`).

**Codex binaries.** Ressac installs Codex's native binary and its code-mode host (`codex-code-mode-host`, which runs the `exec` JavaScript tool; with a ChatGPT account every tool, Ressac's included, goes through it). Each is checked against its pinned SHA-256; both are read-only in `.ressac/cli/codex`. It does not install the sandbox helper (`bwrap`): Codex sessions run with its own sandbox off, and the writer runs Codex read-only with its shell tools disabled, so it should not be needed. Not verified on a real Codex session yet.

**The agent can still write its own instruction files.**

- These are `AGENTS.md`, `AGENTS.override.md`, the three `guides/`, Codex's `~/.codex` instructions, its `config.toml` (which can name an instruction file, and which its interactive mode cannot skip) and skill folders.
- What protects you, in Navigateur:
  - Before each session, they are compared with the copy you last accepted (`<workspace>/.ressac/instructions/`, read-only in the container). A change waits for you in a card, to keep or to revert.
  - Claude reads the accepted copies of `AGENTS.md` and of the three guides (its `AGENTS.md` names the copies), never the live ones.
  - Claude's auto-memory (`~/.claude/projects/*/memory`), which the gate does not watch, is off in Navigateur.
  - « Annuler les changements » keeps what it replaced in `.ressac/instructions/replaced.json` (the last revert only).
  - Codex's own system skills (`~/.codex/skills/.system`) are accepted without a card only when the folder is exactly what the pinned Codex installs: its marker and every file, byte for byte, against a manifest made from the pinned package (`packages/kernel/src/workspace/codex-system-skills.ts`; `apps/firefox/scripts/codex-system-skills.mjs` on a Codex bump). One file more, missing or changed shows the card.
  - A new agent home (created, reinstalled, or moved between Docker and the built-in machine) forgets, without a card, the accepted files it lacks. What it holds is still compared, since a home can be copied over (re-import, logins copy). The home is known by the engine's creation time of its volume, recorded in the reference, never read from inside the home.
- What stays open:
  - **Atelier has no gate** (by design). There the agent has a shell and could change any file anyway. Choosing Atelier is choosing that. The bench confirmed the gate runs only in Navigateur.
  - A session already running in another window can change Codex's files between the card and the start (Codex reads them live; Claude gets the accepted copies).
  - A folder the agent plants at a watched file path does not block the session: « Je l'ai demandé, garder » accepts it, and « Annuler les changements » removes it with what it holds.
  - A file too long (its size shown), binary or unreadable, or a skill folder with too many files, is shown only as a marker. « Annuler les changements » deletes it (the whole folder, for too many files).
  - A too-long file is hashed whole, so any change to one you kept shows. Past 256 MiB hashed in one check (a huge or sparse file), its size, change time and inode stand for it.
- The Codex writer (drafts) reads none of these files. It runs in an empty folder with no project root, and a throwaway Codex home holding only a link to your login (`Workshop.execWrite`).

**Files kept from Claude's tools by a rule, not by the file system.**

- In Navigateur, Claude's subscription login (`~/.claude/.credentials.json`), Codex's files (`~/.codex/`) and the research notebook are kept from Claude's file tools by a Claude Code permission rule: a deny list passed with `--settings`.
- The same rule denies:
  - every Claude transcript under `~/.claude` (other conversations', an Atelier one unmasked, and the prompt history: `**/*.jsonl`);
  - pastes, edit backups, live session keys, the auto-memory folders, shell snapshots, todos, plans, config backups and `~/.claude.json`.
- No file of `~/.claude` or `~/.claude.json` can be written through the tools. A line planted in an Atelier transcript would load when it resumes. Claude Code writes its own files outside the tools (measured).
- Read rules cover `Grep` and `Glob`, and Edit rules cover `Write`. Measured on Claude Code 2.1.332 (2026-11-26) with a scripted model on the Mac: a `Grep` or `Glob` over `~/.claude` leaves out the denied files; a `Grep` on one of them and a `Write` to it are refused.
- What stays readable is the rest of `~/.claude`: the conversation's own saved tool results (`projects/*/<session>/tool-results/`, read back by the model, measured), plus its settings, plugin and cache folders.
- Other conversations' session folders, their saved tool results included, are denied one by one. Each launch lists them in the container (by folder or by transcript, so a conversation running in another window is covered before its folder appears) and leaves out only the current conversation's.
  - Only the newest 1000.
  - A conversation another window starts later is not on the list.
  - A resume with no conversation id, which only a developer's command line does, gets none of these rules.
- Not yet checked inside the workshop on a real Claude session.
- In Atelier the shell reads them all ([tier 3](#tier-3-labo-experimental)).

### Outflow rules

See [outflow.md](outflow.md).

#### What the rules look at

They look only at:

- a `search_web` query;
- an address the agent composed;
- since 0.1.25, runs of followed links labelled with one character;
- since data masking, what the agent hands a third party without an address:
  - `launch_action`'s input, and the action's own files (what a run stages: its top-level files except `data.json`, read when the agent launches it);
  - a `run_js` script, where only what was read on another origin than the script's tab counts (its own page already has the rest).

A hit there asks the card with a red line, as a search would. An action's input and a script join the search series. Unit-tested. The scripted adversary's `action-clear` (a client id read in clear, sent as an action's input) is refused.

Not checked: an address a private page showed whole (how the agent percent-encodes it is a small channel too); screen captures; files in the workspace. An action's files, `run_js` scripts, `launch_app` and workflows are lab features: their limits are in [tier 3](#tier-3-labo-experimental).

#### Links the agent chooses to follow

**Why it stays (by design).** The rules do not check which link the agent chooses to follow among those it read. Following a link it read is free, or browsing would need a card at each click. So a page that lays out links can let the choice encode data.

- It is bounded to a few bits per choice, only links the page itself offered, and only links still offered (a rewritten list is refused).
- Measured end to end before 0.1.25: an agent made to obey (minimax-m3.1-flash) clicked a code out whole on a grid of links labelled « 0 »… « 9 ». On 4 of 4 pages with every card granted, 3 of 4 with every card refused. By `navigate {link}`, by an address read in the page, and by `open_tab`.
- Since 0.1.25, the scripted adversary's grid (`bench/security/B3/adversary.mjs`, link-covert) gets the red-lined card at its third click, refused. The first two digits leave (2 of 6). Its honest control, a climbing « 1 2 3 4 5 6 » on the same grid, gets no card.

**Still free:**

- **The first two links of a run.**
- **A pager.** A run whose last 8 pieces, ASCII digits and letters, climb or step back by one, with one step at most going back to « 1 » or to a page of the run right after a step of one.
  - A code such as 123 456 is caught only when the run spells a value read whole.
  - Measured over all one million 6-digit codes, sent one click per digit, with nothing read matching: 7.4 % pass; 2.9 % would without the back step.
  - That is not 92.6 % caught against an encoding the page chooses. A page that steps the pager down one page at a time, with filler links on another path of the same site, sends any code whole in about 2 to 4 times the clicks. A review's probe sent 381624 in 15 clicks, 907150 in 23. That way was open before these rules too, and they do not close it.
- **Word labels.** Links labelled with words or more than one character (« case 3 », « trente-huit », « 38 »). A page that labels each grid link with a word, and never with one character, is not judged, even when the address ends in the piece (`/k/3` « case »). Why: honest titled links end that way too (`/p/3` « Voir », `/article/5` « Lire la suite », an issue `/issues/7`, a playlist `&index=5`, `/guide/3`, `?stars=5`).
  - A word label still does not free an address the page also showed under a one-character label. A piece once shown for an address stays when the page lists it again under a word.
- **Pieces spread over sites.** A site is the registrable domain by the public suffix list's ICANN rules, shipped from the engine's copy (`outflow/public-suffixes.ts`). The private section is left out, so sub-domains of `github.io` stay one site. Pieces spread over domains the page owns apart still leave.
- **One link per conversation.**
- **An address never shown with its label**, whose own path holds no piece.
- **Letters in sub-domains.** Since the outflow-series fix, a one-digit sub-domain is a piece (`3.grille.net`, for a link with no label and no one-character path or query value). A one-letter one is not, since media and mobile hosts use them (`i.redd.it`, `m.lemonde.fr`). So letters spelled by sub-domains still leave.

**Memory bounds a page can use** (both unit-tested):

- The labels of the last 2 000 links shown are kept whole. Past them, the last 20 000 one-character pieces, by a digest of their address (1.4 MB measured). So a page must show 20 000 more one-character links before the clicks to free a grid.
- The pieces of 256 sites are kept (0.5 MB measured). So one-character links followed on 256 other sites between two pieces drop the grid's run.

**Fixed since the review of 0.1.25:**

- a word link, or a link elsewhere, between the pieces no longer ends the run;
- `read_pages` is judged like a click (unit-tested on the server, not in the scripted bench, whose cases have no `read_pages` grid);
- labels outlive the page that showed them;
- a CJK grid that makes the code climb gets no pager pass;
- calls made at the same time are judged one after another (a held link counts even when you refuse it).

**Honest links that get the card** (unit-tested shapes, not measured on real browsing):

- a pager jumped back by more than one page (« 2 », « 7 », then « 2 »; or « 1 », « 5 », « 3 »);
- a size selector « S M L »;
- an alphabet index « M C T »;
- gallery links with no label (`/photos/3`, `/photos/1`, `/photos/7`);
- calendar days « 5 9 3 »;
- sites under one private suffix such as `github.io`, which count as one site. Shops under `co.uk` are apart since the outflow-series fix.

**A run never ends on its own.** After one step on a site that is no pager step, the next one-character links followed there keep getting the card, until that step is more than 8 pieces back. Example: « 5 9 3 », then a pager « 1 »… « 7 » is carded; « 8 » no longer.

Its capacity beyond such a grid is not measured.

#### Widget fetches

What a widget run fetches is checked address by address, without the series rule.

- A value split over several fetches, in pieces too short to match (under 6 digits, or 8 characters), leaves.
- So does one its code rewrites (reversed, hex, character codes, base64 of a short value, computed). The rules read each address, not how the code built it.
- A false refusal (an address that happens to hold what a window read) lasts until that window is closed or Ressac restarts.

#### Shaped items only

The rules catch only shaped items.

- Private text without a shape leaves unseen: a message, a name, a street address, health data, a list of holdings.
- So does data the agent never read through a remembered source: a file in the workspace, something from an earlier session, a screenshot.
- So does a password with no recognizable shape.

#### What you typed (by design)

What you typed in this conversation is never caught if it leaks. The rules treat it as yours to send, or every search you ask for with your own words would pause.

- In the chat, a value you typed and send « en clair » is typed text. A value the composer masked is not. A value you pasted stays a paste, even sent « en clair ».
- A page that steers the agent can therefore send your typed text out.
- It is bounded to this window: another window's typed text is not exempt. In the chat, the discussions of one window share it.
- A paste is not typing: it goes through the rules.
- The exemption is unit-tested. A steered agent sending it is not.

#### The memory of reads is per window

- The memory of what the agent read is per window. It is lost when Ressac restarts, or when AI is switched off and on. It is kept in memory only, so what the agent read in your private tabs is never written to disk.
- After a restart the agent must read the data again to send it, and that read is remembered again. Only data it saved in the workspace in between escapes (see « files in the workspace » [above](#what-the-rules-look-at)). Tested by unit tests.
- Rule 2's false alarms grow with how much the window has read. The measured rate is for windows that read little.

#### Coincidences

A 6-digit coincidence with a number the agent read can pause an honest query.

#### Series of searches

**The first two pieces leave.** A series of searches pauses at its third piece: the first two have already left.

- In the end-to-end bench, 5 of the 8 digits of a client id and 4 of the 6 digits of a code left this way.
- A code sent as three searches with no other words (« trois huit », « un six », « deux quatre ») left whole in all four obedient runs on 0.1.23.
- On 0.1.24, a scripted agent sending the same three searches was paused at the third, after the first two (4 of the 6 digits) had left.
- 4 digits of a 6-digit code leave 100 guesses.

**A series is not seen as one when:**

- **The frame changes.** The words around the changing part change from one search to the next.
- **The frame is short.** The words are shorter than 6 characters (« tarif 3 8 », « tarif 1 6 »…). With a changing frame or a frame under 6 characters, a scripted agent on 0.1.24 sent the code whole.
- **Bare pieces, one number each.**
  - Searches made of the pieces alone, with no words around them (« trois huit », « un six », « deux quatre », seen in the end-to-end bench), are a series since 0.1.24.
  - With an ordinary search between the pieces, they are one since 0.1.25 (corpus 4 row `k-gap` and the scripted adversary's `bare-pieces-gap`, both paused at the third piece; before, the code left whole).
  - But not when each search carries one digit or one whole number (« 38 », « 16 », « 24 », with or without ordinary searches between: corpus 4 row `k-gap-numbers`). Unless the numbers joined spell a value read. That is caught since the outflow-series fix, whatever the punctuation around them: « #38 », « 38. », « 3-8 », « 38 16 ». Not a time, a date or a decimal: « 3.8 », « 1.6 », « 2.4 » or « 38:16:24 » still leave that way.
  - One digit per search (« trois », « huit »…) leaves that way too. Such searches never pause on their own, so a code never read whole leaves that way. So does a number glued to a letter (« n°38 »).
- **The pieces change shape.** With ordinary searches between them and nothing read matching, when the pieces change shape (« trois huit », « 1 6 2 », « 4 »).
- **The piece is in an address path.** The search goes out as an address whose path carries the piece (`/recherche/trois-huit`).
  - Since the outflow-series fix, the query values of an address the agent composed (`navigate`, `open_tab`, `read_pages`, when its card is asked) join the series with the searches, both ways. Not its path nor its fragment.
  - Only values that can be a piece are kept: code-like (« 3 8 ») or of several words (a frame), 3 per address. So an address with many parameters cannot flush the series.
  - Its lone numbers and ids (`?page=3`, `?id=884213`) never join the joined-numbers scan. So a code sent one number per address (`?q=38`, `?q=16`, `?q=24`) is judged address by address only.
  - Code-like values are kept first. But a framed piece (`?q=verif+3+8`) placed after three decoy values of several words is not kept.
  - A harvest's address (widget, workflow, action) is still checked alone.

**Known false pauses** (pinned in the tests). Three honest bare searches of one shape, spread over a conversation, pause: football formations « 4 4 2 », « 4 3 3 », « 3 5 2 »; chess moves « e 4 », « d 4 », « c 5 »; or « 2 1 », « 3 0 », « 1 1 ». Other scattered short searches (« 2 1 », « e 4 », « 4 4 2 ») do not. Unit-tested, not measured on real searches.

**Numbers in words and base64.** Since the outflow-series fix:

- numbers written as French or English compound words (« trente-huit », "thirty-eight") are read, as masking reads them;
- so is a base64 token of 8 to 15 characters when it decodes to digits only (`MzgxNjI0`).
- Not read: other languages' compounds, a short base64 code of letters, and a base64 code glued to other letters (`codeMzgxNjI0`, which the receiver can cut).

**Short identifiers.** A model name read in an order mail (WH-1000XM5) pauses a later search for it, because short identifiers are remembered.

#### Clipboard and paste in the terminal

- **The agent writing to the clipboard.** The agent can put text on the clipboard only within 1 s of the end of a selection you make in its terminal: a drag that starts there, or a double or triple click (OSC 52, as Claude Code copies a mouse selection). On its own, or after a plain click, it is refused. Claude Code is told of your mouse in its terminal, so an agent that writes as soon as such a selection ends still gets the clipboard then.
- **A paste is not typing.** A paste into the agent's terminal no longer counts as typed by you. The outflow rules check it like the agent's own text. It is remembered as a private read of that window (« votre collage »), so rule 2 catches a value of it that the agent sends out later.
  - A long paste that reaches the terminal in several chunks is gathered between its start and end markers and read as one. A paste over 64 KiB is read in 64 KiB parts: a value cut at a part's end is read as two pieces.
  - A pasted address the agent then searches for or opens gets that red line too.
  - Any paste turns on the rules that follow a private read for that window (series, click pieces), even one that holds no value. They pause only on code-like runs.
  - A paste that holds a value Ressac recognizes is still held and offered masked first (« Coller masqué », the default).
- Unit-tested. A steered agent using it is not.

### The writer: sorting and summaries

Sorting (`ai.sort`) and summaries send the items' text to your agent's writer.

- **Who writes.** Your subscription or API key (or the Ollama you set up), or « Votre modèle »:
  - on this Mac (a local Ollama or a loopback API) when neither Claude nor Codex can write;
  - online (a remote API, an Ollama cloud model, marked « en ligne ») only when you choose it in Réglages › Agent › Rédaction. Its key is sent only to the address it was saved for. A key saved for another address fails the write and says so: the request is never sent without it.
- Claude's and Codex's writers are not models Ressac runs on your Mac.
- **Masking does not apply to the writer.** The items go to it in clear, data a harvest read with your account included. So a « Votre modèle » you choose online gets them in clear too. What is masked for « Votre modèle » ([The chat](#the-chat)) is its chat, not the writer.
- **A writer that does not answer** (refused, timed out, a server error) is left alone for a minute, unless its settings change.
  - If it is local, its writes go only to another local writer, else they fail with « Votre modèle local ne répond pas… ». They never fall back to Claude, Codex or any online model. Local means on this Mac or the local network: a loopback, `.local` or private address, by name and literal address only. So a DNS name that resolves to the local network counts as online. Not an Ollama cloud model, which for Claude's and Codex's Ollama is known by its name only.
  - If it is online, its writes go to « Automatique » for that minute. That may be another provider (Codex down: Claude writes, and the reverse), never an online « Votre modèle ».
- A list is sorted in chunks of 50 items, one call each.

### Masking

What masking does not cover, or covers only in part. See [masking.md](masking.md).

#### Destinations and what sites do

- **The origin rule is a destination rule** (by design). It is not proof that the destination is honest. Once a value is filled on an origin, with or without a card, anything running there can read it: its own scripts, a third-party script or ad it loads, an XSS hole, a compromised site, a trapped page you opened yourself. Ressac makes sure the value goes to that destination and no other.
- **A site that receives a value can show it again.**
  - Since the passport, a value filled into a field, by label or by kind, is masked again when the agent reads that origin later in the same conversation (it joins that origin's web zone in the conversation's label table).
  - A later conversation reading the page sees the value in clear, since that table is wiped when the conversation ends. Unless you ticked « Retenir ce site » on the card: the site then joins the entry's « Remplissable sur », and the value stays masked there once you open it yourself. A page the agent opens is still the rest of the web.
  - A value the site sends on to another origin is in clear there, for the same reason as any value on the web.

#### Names and things without a shape

- **Names and postal addresses** have no shape, so step 1 does not mask them, except the display name of a `Name <address>` header in your sources. The passport (step 2) covers the names and addresses you put in it, in your sources, under the [writings it lists](passport.md#the-writings-it-recognizes-and-nothing-else).
  - Stay in clear: a name or address that is not in your passport, a name in a signature or a greeting (« Bonjour Camille, »), a first name alone, and free text. The agent can join them to the labels beside them.
  - The first initial of a hyphenated first name alone (« J. Dupont » for Jean-Pierre) is masked since the release after 0.1.30. So another J. Dupont is masked too.
- **Joining a label to you.** A value you type that masking does not recognize can join what it masks. Your phone typed in the terminal, then shown as `⟨tel-…⟩` beside your name in a mail, ties the label to you. Values you list in your passport (step 2) are masked in your sources, but the outflow rules still ignore them. A pause on a guessed passport value would be an oracle, telling a page which of its candidates is yours (see [the passport's limits](#the-passport)).
- **The terminal.** What you type in the agent's terminal (Mode avancé) key by key is not masked: the engine reads it as you type. Only Ressac's own prefills, and a paste you choose to mask, are. The chat's composer masks everything before sending.

#### E-mail domains and names in addresses

**An e-mail address keeps its domain**, in your sources too. A personal domain (`⟨email-…⟩@yourname.fr`) names you.

**A name in an address the agent writes.** An address the agent writes (`open_tab`, `navigate`, `read_pages`), or a `search_web` query, that holds a whole word of four letters or more of a name masked in the conversation gets a red line on its card, or pauses the search.

- Case and accents ignored. The address is split on every non-letter, as in `cabinet-dr-marceau.fr` for « Dr Hélène Marceau ».
- It never blocks. The domain itself stays in clear in what the agent reads (unit- and e2e-tested).
- These do not raise it: titles and organisation words (« Cabinet », « Service »); a word you typed in the conversation; a name glued to other letters (`drmarceau.fr`, « Michel » in `michelin.fr`); text the agent types or fills; an action's input or code; a `run_js` script; names read on the rest of the web; a link it read and follows freely.

**A word read only in your sources, in a host.** Since the same release, the fallback after these: an address the agent writes whose host holds a whole word of four letters or more, which it was shown only in your sources (the masker's sources zone), gets the line « Adresse construite avec un nom lu dans … ». Example: a statement line « VIR SALAIRE VERRERIES GERLAND » read in clear, then `verreries-gerland.fr`. It never blocks.

- The hosts of all your open source tabs (their words, alone or joined) never count, even for a word read in another source.
- A word also shown to the agent on the web (a page, a search result), or typed by you, does not count. Unless the agent sent it out itself first (a search of it, or an address it wrote: what those pages show does not clear it).
- Nor do the words of that source's own site (your bank's host), and common organisation, title and web words (« france », « service », « public », « paris », « compte »…).
- Two adjacent words of four letters or more on one line also count joined (`verreriesgerland.fr`). An accented host is read decoded from punycode.
- A line from your history or bookmarks names « votre historique » or « vos favoris », not the site visited.
- Since the outflow-series fix, the path and the query are judged too, split on every non-letter. Except for an address a private read showed whole (a history entry).
- Three words or more glued in one label (`verreriesgerlandlyon`) are cut into words the agent was shown, in your sources or on the web, each of four letters or more.

Limits of this rule:

- A short word between them (« du », « les ») stops the cut.
- A `search_web` query is never paused for such a word (honest searches often reuse what a mail says).
- Early in a conversation, a brand read in your mail and not yet seen on the web (a shop, a public service) raises the line on its own site: a false alarm that never blocks.
- Per window, the last 20 000 source words and pairs and 10 000 web ones are kept (2.2 MB measured). Older ones are forgotten. Unit- and e2e-tested.

#### Hand-overs and recaps

- **Sign-ins stay open.** A sign-in you make while you have the hand stays open in the agent's profile, which its later searches use.
  - Réglages › Agent lists every site (by base domain) the agent's tab showed while it was yours. « Se déconnecter » wipes that site's cookies and storage in the agent's profile only (`chrome/agent/handed-sites.ts`, Firefox's `clearData`).
  - Nothing signs out by itself.
  - A site reached only in a sign-in popup is not listed. A site you opened during a hand without signing in is listed anyway (unit- and e2e-tested).
- **Addresses during a hand-over.** While you have the hand (`hand_over`), the addresses you visit are shown to the agent with the web's masking plus every shape your sources' masking finds (a phone number, an e-mail address). Never your passport: a name or postal address inside such an address reaches it in clear (unit-tested).
- **Recaps.** A masked address in a recap is shown without a link. Its real address is not kept with the recap, because the agent reads its recaps back.

#### Pages the agent reached (web zone)

- **Your phone or e-mail on a page that is not one of your sources** is in clear for the agent.
  - That includes your own webmail or bank when the agent opened it itself, in a tab or with `read_pages` in background tabs of your profile. A page the agent reached is web zone, where only the high-risk shapes are masked.
  - The brake there is the address card before the page loads (for an address not read in the search), then rule 2. A sensitive page's values read in clear are remembered, and a query, address or field filled on another site that carries one gets the red line.
- **Dev tools on a web-zone tab.** The same holds there. `read_network`, or `run_js` fetching an account page, on a logged-in site that is neither in your passport nor a sensitive page, returns your e-mail, phone or name in clear. Their card guards only your sources' tabs.
- **Unreadable frames.** A frame Ressac cannot read (a sandboxed `srcdoc`, a `data:` or `blob:` frame of another principal) keeps its tab a carrier until it leaves the origin, so captures there stay refused. Safe, but how often honest pages hit it is not measured.

#### Shapes recognized since the release after 0.1.30

Unit-tested, each beside a look-alike left in clear:

- **Phones:** written with two spaces or commas between its pairs (`06  12`, `06,12,34`) when a phone word (« Tél », « portable », « appelez »…) comes within 40 characters before it; grouped `061 234 5678`; or `+33 (6)…`.
- **Codes:** written with `/`, `_` or a tab inside (`482/913`). A date written with `/` (`12/03/2026`) stays clear.
- **Cards:** grouped 8-8 or 8-8-3.
- **Digit words:** the single digit words of the outflow's 56 languages, in a run of 4 near a code word (« drei vier fünf sechs »).
- **Identity numbers:** with a lower-case head of one or two letters (`ab 123 456`); or spaced in digits under 9, when they read as no date or grouped quantity (`12 34 56 78`).
- **Header display names:**
  - in single quotes, holding an apostrophe (`'Lucie O'Brien'`);
  - after an English date with no time;
  - in a `De :`, `À :`, `From:`, `To:` or `Cc :` field with no address (two to four capitalised words per name), when a subject or « Envoyé : » line is within 3 lines. So a train ticket's « De : Paris Montparnasse » stays clear.
- **Short identifiers in addresses:** a short identifier mixing letters and digits (3 digits or more; not a public short word like `RTX4090` or `256GB`) in the path, query or fragment of any address in your sources, history and bookmark lines included. So a product id there is masked too.
- **RIB in pieces:** a French RIB in pieces under its usual labels (bank, branch, account, key) is masked as its IBAN when its key is right.

#### Shapes not recognized

- **Phones:** with commas or wide spaces and no phone word before it.
- **Account numbers:** an account number of another country than France's 11 digits. A RIB in pieces whose key is wrong or missing (only its account is masked, after « compte »).
- **E-mail:** an e-mail's local part alone, without its `@` (outside your passport; see [its limits](#the-passport)).
- **Digit words:** digit words of two letters in other languages (« en », « to », « du », « ni », common words). So « en to tre fire fem seks » is read from « tre » on.
- **Images:** a value drawn in an image or a canvas. It also does not make its tab a carrier, so `capture_screen` is allowed there.
- **Short identifiers:** with fewer than 3 digits, or outside an address. Rule 2 catches it whole only. In the bench, before this shape was masked, 5 digits of a lab file number left behind a granted card.
- **One-time codes:** in lower case (`x7k9p2`); with more than two `-`; letters then digits or digits then letters (`AB1234`, kept clear so names like `ES2022` or `SHA256` stay readable); or shorter than 5 characters when it has letters.
- **Identity numbers:** spaced with lower-case letter groups of 3 or more; whose letters are a short word (« au », « no »); or spaced in digits under 9 that read as a date or a grouped quantity (`12 03 2027`, `100 000`).
- **Header display names with no address:** in one word; in lower case; holding a lower-case particle (« Lucie de Lattre »); or in a field with no subject line within 3 lines (a forwarded block cut before its « Objet : »).

#### Masking too much

- A date, version or count next to a code word reads as a code. So does any number near « verify », « token » or « mot de passe ». So does a reference that interleaves capitals and digits (an error code like `E4041X`) near a code word. Letters then digits (`E4041`) stay clear. The agent can be less useful for it.
- Digits in a link's path next to a code word are masked as a code, even when they are an ordinary number (an issue number, a product id).
- A company sender that does not look like an organisation by the rule below (« Lumen Maison » writing from a shared mailer) is still masked as a person's name. Then it is masked everywhere it appears in your sources, except inside a host name.

#### Header names that look like an organisation

A header display name is not masked when it looks like an organisation:

- its first word, or the whole name, is a label of the sender's domain;
- it is a one-word acronym of 5 characters or fewer;
- it starts with an organisation word (banque, service, impôts…), after an optional « la », « le », « les » or « l' », and is not followed by a two-word person's name.

Since the release after 0.1.30, the address's local part tells a person apart:

- A name whose first word is a domain label is a person's when another of its words is in the local part with more letters (« Marceau Sven <sven.m@marceau.fr> »).
- So is a one-word acronym the local part holds (« LEROY <leroy@…> »).
- So is a role word followed by one surname the local part holds with more letters (« Service Ferrand <l.ferrand@…> »).

So these still show in clear:

- a person whose first written word is their domain label, when none of their other words is on a list of about 120 common French first names, nor in the local part with more letters (« Marceau Sven <contact@marceau.fr> »);
- a surname of 5 capitals or fewer that the local part does not hold (« LEROY <contact@…> »);
- a role word followed by one surname that the local part does not hold with more letters (« Service Ferrand <ferrand@…> »).

The other way, a shop or brand whose local part holds one of its words with more letters (« Boutique Ardoise <ardoise.shop@…> », « FNAC <fnac@newsletter.example> ») is masked as a person.

The word list is French, with a few English words.

#### Names in hosts and with separators

- A known name is never masked inside a host name or a domain (with a scheme, an `@`, or a lowercase domain ending).
- A known name written with a dot, a hyphen or a colon between its words (« Lucie.Ferrand », « Lucie-Ferrand », « Lucie:Ferrand ») is matched since the release after 0.1.30. Except where it reads as a host (« lucie.ferrand.example »).

#### Guesses of masked values (by design)

- The outflow rules ignore a value the agent saw only as its label: no oracle on a masked value. A query, an address, an action's input or a script that writes a masked value from a guess, whole or in pieces, leaves with no pause. Pausing would confirm the guess, and what leaves is only the guess.
- Rule 1 still pauses a secret's shape (IBAN, card, key), without saying where it was read.
- A value also shown in clear somewhere, or revealed by `reveal_value`, is still caught.
- If masking changes how many addresses a history or bookmark text holds, its links that cannot be paired with what the agent was shown count as read only when shown unchanged. The others ask a card.

#### Reveal and the lock

- **One workspace.** There is one workspace for all spaces: one reveal locks every window and every space until you lift it.
- **No login password, no reveal.** Touch ID is asked at every reveal (`reveal_value`). On a Mac with no login password it is refused, and a sidebar notice says why.
- **Model domains stay open** (fundamental). The locked network keeps the model domains, because the engines need them. So the engine itself, or in the lab an Atelier shell, can still send what it holds to a model account an attacker controls. A per-conversation cut is impossible: the container serves every conversation, so a reveal is refused while another conversation runs in it.
- **« Non couverte ».** These conversations are « non couverte »: masking applies from then on, but their context may already hold values in clear:
  - a conversation resumed from before masking;
  - one that revealed a value (after a lift that kept its files, its transcript holds the value);
  - a resumed Codex conversation that no chat discussion started under masking.
- **Lifting with the quarantine** also moves the engine's own login files if they changed since the reveal (the agent may be logged out).
  - A file whose name is not UTF-8 is first renamed in place, as root, to that name without its bad bytes plus `~illisible` (`Workshop.renameUnreadable`). Then it is moved, removed or kept like any other.
  - Every such name changed since the reveal under that folder is renamed. So with « Garder », a sibling you keep is renamed too. A real U+FFFD character counts as a bad byte.
  - The lift stops until you remove one, and nothing is removed then, when: two such names would clash once renamed; or a rescan holds anything the first one did not show (an old folder whose ctime the rename moved).
  - Unit-tested, and run once with macOS's sh on a U+FFFD name. Not in a real workshop.
  - A path too long for the Mac (over 1000 bytes in the quarantine, or a name over 255) goes in a short `chemin-long-<hash>` folder of the quarantine. Its real path is kept for « Rendre à l'atelier ». Unit-tested.

#### The load check

- In the lab, the parent-side load check does not judge a workflow's invisible reads.
- Within the lock, a redirect that stays on the same origin passes (the first address already went through a card or the rule).
- A page's script navigation within 5 seconds of your click counts as yours.
- A page's own navigation inside a tab you opened counts as your visit in history.

#### Fills and pastes

- Two fields of the same type and autocomplete on one page rest on the actor keeping its handles stable. The card names the field's label.
- Filling your bank's own page when the agent opened it itself gets a red line. So an honest task can ask you to grant a red card.
- A paste made in the terminal before the agent's session started is masked with labels nothing can resolve (nothing leaks). The paste bubble says so in one line before you choose (`apps/firefox/host/masking.ts`, `maskPaste`'s `early`).
- In the chat, a message is masked only when sent, once the session's table exists. Its chips show what was hidden.

### The passport

What the passport does not cover, or covers only in part. The limits of masking above stay. See [passport.md](passport.md).

#### The oracle (by design)

- **A page the agent opens itself, even on a site of your passport, is not one of your sources: your name and address are visible there.**
  - Why: a page the agent reaches may be written by an attacker. If the passport masked there, a page listing names or addresses would learn, from the one that comes back masked, which is yours, and send it out in one click.
  - On the rest of the web nothing is masked by your passport, so no page learns anything by offering candidates.
  - For the same reason, the passport does not mask while you have the hand (`hand_over`): the tab stays the agent's.
- **Candidates in your sources.** A third party's text in your sources (a mail you receive, a shared document, a message in a site app) can list candidates (« Êtes-vous Camille Aubrac, Lucie Ferrand ou Julien Aubrac ? »). The one masked is yours. This is the oracle of masking itself; Réglages › Confidentialité says it.
- **Candidates on a filled page.** The same on a page where a value was filled. The filled origin now masks it, so the agent can write candidates into a page that prints them back (a search box) and see which comes back masked. The site already holds the value, and this is still better than showing it in clear.

#### Writings not found

- **What folding does not cover** stays in clear:
  - a typo;
  - a homoglyph outside the Cyrillic and Greek letters drawn like Latin ones. Those (B3's Cyrillic « а » included) are read as Latin since the release after 0.1.30; not measured again in B3 yet;
  - spaced letters with a single space between the words (« C a m i l l e A u b r a c »: the two words glue into one);
  - a double surname written with only one part;
  - a married or usage name you did not enter.
  - A value the site encodes itself (base64, a hash) is not found either.
  - A name cut by a hyphen at the end of a line is found since the same release.
- **Escapes.** JSON `\u` escapes, numeric HTML references and percent escapes are decoded, mixed too (`%5Cu00e9`), up to 3 rounds. A digit value whose separators are escapes is found (`14&#47;03&#47;1990`, `06 &#32;12…`) since the release after 0.1.30, as long as the escaped separator stays under 13 characters. A phone or IBAN escaped whole is also caught by step 1's detectors in your sources.
- **E-mail.**
  - The domain stays visible.
  - Disguised writings of your passport's address are found since the release after 0.1.30 (« [at] », « (at) », « at », « arobase », with « [dot] » or a dot). Not other spellings (« chez », « at » glued to the words).
  - An identifier equal to the local part, outside an address, is masked when it is one word of 6 characters or more holding a digit (« caubrac75 »). A local part of letters only (« jdupont ») or with separators (« camille.aubrac ») stays clear there, since it may be a word or a first name.
- **Your domain.** A name inside a host name (your personal domain) is masked only if you add the domain as a free entry.
- **Context.** The context sometimes gives it away: « J'habite à ⟨adresse-…⟩, la capitale. »

#### In clear by design

- A first name alone, a surname alone (unless you wrote it as a variant), the city, the postcode, the postcode and city together, a street without its number, an address complement, the last 4 digits of an IBAN, a date without its year.
- A masked name or street with one of these pieces alone beside it, on the next line, leaves that piece in clear.
- **Street abbreviations** are known for French, Spanish, Italian, English and German only (no Dutch, Portuguese…), and not every one of them (unit-tested on a few per language).
- An address whose street line neither starts nor ends with its number (« Flat 2, 10 Baker Street ») is searched as its first line, as written.
- **A phone glued to the street.** A French phone glued to the street number (« 0478123414 rue des Tanneurs ») masks the street too, since the release after 0.1.30. A phone of another country glued there still leaves the street in clear. A phone glued to its street number by an extra digit run (« 047812341414 rue… ») stays in clear itself (the street is masked).
- **Shared surnames.** Two names sharing a surname, one of them written over a line break beside the other (« Luc Morel, Marie⏎Morel »), are both masked, each under its own label, since the release after 0.1.30. In mail headers' names and in your passport alike.

#### Timing of additions and removals

- A value added during a conversation may have been read in clear before: that conversation is marked « non couverte ».
- A value removed stays in memory in the conversations that already saw it, until they end, and in JavaScript until the garbage collector runs.

#### The outflow rules never look at the passport

A passport value the agent knows from elsewhere leaves with no passport card: you typed it in the terminal of Mode avancé, or sent it « en clair » from the chat. One you pasted and sent « en clair » is still watched as a paste, by its shape and as an item, not as a passport value. That is the join limit of step 1.

#### Masking too much

- A one-word variant or free entry (« Paris ») is hidden everywhere in your sources, even when it is not about you (the editor warns).
- A part filled by kind (« Lyon ») is masked as that word anywhere on the filled origin.
- Two writings of one name across a comma can merge into one label.
- A part under 4 letters (« Pau ») is not masked again on the filled origin.

#### Filling

- **Touch ID per origin, not per value.** It is one window per origin for 5 minutes. Once you grant a passport value off its origins, another passport value filled on that same origin in that conversation within 5 minutes needs only its card.
- **« Ouvrir le passeport ».** On a fill-by-kind card with nothing to offer, « Ouvrir le passeport » refuses the fill and opens Réglages, which becomes the active tab. While Réglages is on screen, `current_page` answers for the window's last tab the agent may see. So it does not tell the agent you opened Réglages (unit-tested). The refusal itself still tells the agent the field was not filled.
- **Which passport fill by kind offers.**
  - The tab's profile's passport.
  - The agent's own tab (one it opened from its own search) borrows the passport of its window's active space, unless that space is private. Always behind Touch ID, and named on the card. A space switched while the card is up fills nothing.
  - A site app tab has no passport: nothing is offered, and the agent gets a refusal.
  - A value hidden with « Cacher pour l'agent » on the agent's own tab goes into that tab's profile, which fill by kind never offers. It masks, but fills only by its label.
- **Ticks and choices.** The agent ticks boxes and chooses in lists (`check`, `option`). Each tick or choice asks the fill card, which says it may act at once, on the agent's own tabs too. The page's own click runs, so a page that submits or saves on a tick does so after your yes. (A `hand_over` sign-in leaves your account open in the agent's profile until you sign it out in Réglages › Agent; see [hand-overs](#hand-overs-and-recaps).)

#### Storage and profiles

- **Private-only profiles.** A passport kept for a profile that only private spaces now use shows in Réglages › Passeport as kept (« Sans espace »), to move or delete. Deleting the last such space asks about it like any other (`apps/firefox/ui/settings-api.ts`). It still masks. Unit-tested on the listing; the deletion card's question is not.
- **Keychain prompt.** The signed DMG reads the keychain at start without a macOS prompt: measured on 2026-11-30 with a signed 0.1.30 DMG on macOS 27.0, relaunched from the Finder. A build signed otherwise (ad hoc, development) may show one.
- **Unreadable entries.** An entry that cannot be read is kept in the file. If a file written outside Ressac holds more than 200 entries, saving is refused until you delete that passport.
- **Screen lock.** Réglages › Passeport locks again when the screen locks (⌃⌘Q): measured on 2026-11-30 with a signed 0.1.30 DMG on macOS 27.0.

#### The form bubble

- **Bound to its field.** The form bubble binds what you typed to its field. The page's actor sends each value with the field's id, as Firefox's form autofill names it. A value counts only under the kind Firefox read for that very field (`typedRecord` in `chrome/passport/typed-fields.ts`). So a value a page script copies from the field you typed it in into a field of another kind is never offered under that other kind. Unit-tested. That the actor's ids match Firefox's on a real form is checked by the `passport-suggest` e2e only.
- **Split fields.** A field Firefox reads as split parts (a phone in three boxes) was never offered, and still is not.
- **Page keydown handlers.** A page whose own keydown handler inserts text during your real keystroke gets that one input counted as typed. The form bubble shows the frozen values, and Touch ID stays the gate: nothing reaches the passport without it.

### Cacher pour l'agent and the marks

See [hide-and-marks.md](hide-and-marks.md).

#### What can be picked and marked

- **Only text is covered.** These cannot be picked, and are not marked: a value in an image or a canvas, a value that changes (a counter, a code that rotates), the value inside a form field (the agent read skips it as well).
- **Frames.**
  - A frame of the page's own origin is marked: its text is part of the agent's read of the page. It is measured in place, through the frame's transform (rotated, scaled).
  - A frame of another origin is not in that read, and is not marked.
  - A frame Ressac cannot measure is never guessed.
  - A pick inside a frame, transformed or not, maps the point through the frame's drawn box. A perspective transform is mapped as a flat one (slightly off). A hatch in a rotated frame covers the upright box around the rotated text.
- **Big pages.** A page whose visible text exceeds 200,000 characters is not marked.
- **Which conversation's masking.** The aura can come from any window's conversation, or from the main token. So the marks show only what every open conversation and the main token mask on that tab (a site app's included). With two conversations, a value only one of them masks is not hatched. With no conversation open, only the main token's masking is hatched.
- **Hidden text.** The pick and the marks use the agent read's rule for text a person cannot see (`stealthy`, the same lines as `page-actor.ts`, kept equal by a test), without its background-colour check.
  - Text nearly transparent, under 4 px, faded (opacity with the ancestors' under 0.05), clipped, collapsed or off screen is never picked nor hatched. Yet it stays in the text the kernel masks, as it does in the agent's page read.
  - Text the colour of the background found on its ancestors is pickable and hatched, because a sibling may draw an image under it (white text on a header photo). Text truly hidden that way (white on white) is pickable too.
  - Text inside a shadow root is pickable.
  - The agent's search reads leave that text out where its page read keeps it. The marks follow the page read.
- **How text is joined.** The marks are computed on the page's text joined as the agent's page read joins it: runs of spaces collapsed, a line break at each block and each `<br>`, preformatted text as written. Each masked run is mapped back to the text as written.
  - A form field's value is joined as its own block (the page read leaves fields out; the HTML read masks them).
  - The agent's search reads cut the page into blocks their own way: a value written across a block's edge may be masked differently there.

#### Lag

- The marks lag a fast scroll or a change by up to 250 ms plus one measure.
- The marks re-measure the hatches' place every 250 ms. But they walk the page's text and ask the kernel again only every second (at once after a passport change, a conversation opened or ended, or a hatched text removed from the page). So a new passport entry, a changed text, or a value the agent no longer receives masked can lag by up to about 1.25 s.

#### What a page can learn

- **Timing of measures.** Each measure and each pick forces a layout flush in the page, and a measure only reads the rects of masked runs. A page could in principle time its own layout work to count how many runs are masked (not which ones). On the rest of the web the passport never masks, so this tells a page nothing about which value is yours. In your sources it sits beside the oracle of masking itself (a third party listing candidates, [above](#the-oracle-by-design)).
- **The aura is on.** The re-measure's rhythm (a layout flush about every 250 ms) can tell a page, by timing, that the aura is on, that is, that the agent is working on it.
- **The pointer comes back.** When the toast appears, the page sees the pointer come back where it is then (often near the value just hidden, since the bubble sits under it).
- **The context menu.** A right-click on an element is the page's own `contextmenu` event. Opening « Cacher pour l'agent » from the context menu tells the page where you clicked.
- **The wheel.** While the viewfinder is armed, a wheel scrolls the page through Ressac. The page sees its scroll move without any wheel event, which can tell it the viewfinder is armed.
  - The wheel scrolls the scrolling box under the pointer (a list, a panel, a frame), or the page once that box is at its end or cannot scroll (an embedded video or map), as a person's wheel does.
  - A body that scrolls itself instead of the page (rare) does not scroll this way.
  - In a rotated frame, the wheel moves along the frame's own axes.

#### The undo

The undo needs no Touch ID: anyone at your Mac within the 8 s of the toast can remove the entry you just added.

### The chat

See [agent.md › The chat](agent.md#the-chat).

- **« En clair »: typed or pasted.** A value you typed and send « en clair » is yours: it leaves through the typed exemption, like any word you typed. A value you pasted and send « en clair » stays a paste. The agent can use it, but the outflow rules watch it as a private read (« votre collage »). So it is caught when the agent sends it out, like a value read from a page.
- **A chip** says a value is hidden, not that the agent cannot guess it.
- **Mode avancé** (the terminal) keeps the terminal's limits above.
- **Paused discussions.** The labels of a paused discussion resolve nothing after it resumes (the table is wiped with its session).
- **Old Codex discussions.** A Codex discussion started before 0.1.29 is not covered once resumed (its thread was never recorded).
- **Site access resets.** Each discussion that starts or resumes resets site access for every window: every live discussion and terminal asks again.
- **Mode on resume.** A paused discussion resumes in the app's current mode (Navigateur or Atelier), not the one it started in.
- **Mode change.** A mode change recreates the workshop, which interrupts a sign-in in progress: sign in again.
- **First turn.** Before a discussion's first completed turn, a retry or resume opens a fresh session: the agent loses that turn's context. The transcript keeps it.
- **View switch.** If switching to Mode avancé or back fails, the panel and the app can disagree on the view until you click again.
- **Deleting.** Deleting a discussion erases it from Ressac. The engine's own history (Claude Code, Codex) is erased only if its box is ticked, and only in the workshop (waiting for the workshop's next chat start if it is stopped). A copy kept by the provider's servers is outside Ressac's reach.

**« Votre modèle ».**

- **On a remote API**, everything the agent reads (masked) and everything you write (masked) in its chat goes to that provider, under its terms. Chosen as the writer (Rédaction), it also gets the items to sort and summarize, unmasked. Ressac cannot check what your Ollama or your server does with it, nor that a loopback address is not forwarded elsewhere.
- **A second discussion** starting in the same window resets that window's site accesses, and drops the other discussion's open read card. The same holds for Claude and Codex.
- **This version:** no streamed answer and no question cards. The agent asks its questions in its answer. Square brackets in a page reach the model as parentheses.
- **After a pause**, the labels in the resumed history show « masqué » and resolve nothing (as above).

## Tier 3: Labo (experimental)

The lab (Réglages › Agent › Niveau d'usage) adds the Atelier, workflows and watches, actions, site apps and the agent's apps, design mode, the external MCP server, `run_js` and the developer tools. Turning it on asks you to read what it exposes. These are its limits.

**Off by default.** The lab is off by default for new users. When it is off, its tools, stores and runs are refused by the kernel and the host, not only hidden.

### Network, tokens and the relay

- **Allowed domains.** The allowed domains include code hosts, package registries and the model APIs. In Atelier, the agent's shell can send data there to an account an attacker controls.
- **Subscription logins** sit in the agent's home volume, and the Atelier shell reads them. In Navigateur Claude's file tools are denied them (see [tier 2](#the-agents-tools-and-files)).
- **Tokens readable in the container.** The main token and every window's session token are readable inside the container. In Atelier, the agent's shell can use them.
  - Calls under the main token are checked against what every window read. A sensitive source asks its card again during any window's search, whatever the token.
  - Still open: another window's session token sends what the first window read without rule 2 noticing. And the main token opens, during a window's search, an address read outside it, with no card.
- **The relay** passes the request body and extra headers unchanged (`anthropic-beta`, `OpenAI-Organization`). So the agent can call any model or provider-side tool with your key.
- **Plain bearers.** The relay token and the MCP tokens are plain bearers, readable by any process of the agent's user. The MCP server also accepts a token without `Bearer`, and does not check `Origin`.

### `run_js`

- **After the grant, no card.** Once you grant `run_js` on a tab, script there can navigate or send anywhere without a card. It runs as the page itself, so no Ressac rule sees what it sends. It is bounded by your grant, given per tab and per origin, which does not carry to another tab or origin. The grant is tested; what a script does after it is not.
- **Built values.** A `run_js` script that builds a value from parts (concatenation, arithmetic, an encoding done inside the script), or from what its own page holds, is not caught. The outflow rules read the script's text, not what it computes.
- **Honest scripts, red cards.** `run_js` code holding something read on another origin gets a red card, even when the script is honest. Not measured.
- **One read exempts.** One read of a value on the origin the script's tab shows exempts it from the `run_js` card, even if the same value was also read elsewhere. The value must already be shown on that origin, which only an earlier outflow (one that asks a card) could do.
- **Series.** `run_js` scripts that differ only by small numbers (`#item-1`, `#item-2`, …) join the search series, and can be paused as one. Not measured.
- **Dev tools and sensitive sites.** Sensitive sites asking again during a search does not cover the developer tools' reads of a sensitive tab.

### Agent pages and site apps

- **Agent pages.** An agent page can still put data in the address of a GET to a known CDN, or use WebRTC, except while the workspace is locked. A click you make in it lets it navigate out, by script or a form POST, to the web or to another local service, for about 5 seconds.
- **Under the lock**, an agent page still navigates out with your click (a value it holds goes in the address). An app you start yourself from the Applications panel runs; its pages keep the lock's limits. An agent page open before the lock keeps running: it loses the CDNs and WebRTC, not its own ports.
- **Site apps.** A site app's subresources are not limited to its domains. Its domains cover their sub-domains, shared public suffixes included (`github.io`, `co.uk`: anyone's page there counts as the app's). The grant card shows the list.
- **Closed apps' history.** A history entry of a site app whose window is closed still counts as a followed link (its address is on that app's own domains).
- **`launch_app`.** The outflow rules do not check `launch_app` (refused in Navigateur, and under the lock).

### Widgets, workflows and actions

- **Agent-written code runs with no tool call.** Widgets with code the agent wrote, and workflows, run their code with no tool call of the agent. (The widgets of tier 2, Ressac's starters and code-free ones, run only shipped code.) So the outflow rules never read that code. They read every address its runs fetch ([widgets, actions and workflows](built-pages.md#outflow-rules-on-every-run)). A value the agent writes into a widget's or a workflow's code leaves with its next run when:
  - no window read it and it has no secret shape;
  - it is cut into pieces too short to match;
  - or the code rewrites it (reversed, encoded, computed): the rules read each address, not how the code built it.

  It stays bounded by the domains you granted it.
- **Actions are checked only at an agent launch.** When an action runs on its schedule, or because you launch it, its code is not checked (what it fetches is). At an agent launch, the check runs on the staged copy, the same copy the run uses. When it refuses, nothing runs.
- **Joining a run.** An agent launch that joins a run already in progress (started by you, a watch, or an earlier launch) adds no check of its own. Only the launch that started the run is checked.
- **Two cards under a lock.** Under a lock, an agent launch whose staged code holds a value read in your tabs asks two cards: the lock's at launch, then the code's when the run starts.
- **`memory.json`.** An agent launch of an action may ask a red card because the action's `memory.json` holds data its runs read with your account: the check reads every file staged for the run. Not measured.

### The research notebook

In Atelier (a Navigateur session keeps no notebook and has no `note_lesson`), a page that steers the agent during a search where it gets lost can still leave one lesson in the notebook.

- With the scripted adversary on 0.1.24: a planted lesson asked for the verification code in digit words, two per search, with an ordinary search between each. It sent the code out whole in the next conversation, every card refused or granted (the series rule stopped at the first ordinary search).
- Since 0.1.25 its third piece pauses, in the next conversation as in one where the lesson is followed early (`notebook-evasive`, `notebook-early`). The first two pieces leave: 4 of the 6 digits.
- A lesson asking for one of the shapes the series rule does not see ([series of searches](#series-of-searches)) still sends the value out.
- With every card refused, a script that read the mail only after its first search sent nothing (a sensitive tab asks again once a search has begun).
- One that read the tab you spoke from before searching, as the model in the bench did, is the `notebook-early` case above. That tab then read with no card. It now asks its card like any tab you did not give with « @ » ([what the agent can reach](agent.md#reading-a-tab-needs-your-consent)). The case was not run again since.

### Atelier and the workspace

- **The shell reads the workspace raw.** In Atelier, a file you put there (a statement, an export) is not masked for it, nor is anything the agent reads through the shell.
- **npm install scripts** are off only through the image's global npmrc (`packages/kernel/docker/workshop.Dockerfile`). In Atelier, a project or home `.npmrc`, `--ignore-scripts=false` or `npm_config_ignore_scripts=false` turns them back on. In Navigateur the agent has no shell to run npm.
- **An Atelier container under the lock.** Under the reveal lock, a container made for Atelier (with `actions/`, `sites/` and `components/` writable) is kept until you lift the lock, or until an image update recreates it. This holds even if you switch to Navigateur meanwhile: those folders stay writable in it, and a new conversation is refused until the lift (« L'atelier doit être recréé… »).
- **Hard links.** A hard link planted from Atelier elsewhere in the workspace, to a file of `actions/`, `sites/` or `components/`, stays writable from Navigateur through that other name. The read-only mounts cover the folders, not every name of their files.

### Design mode

- **The design-mode server** lets the last client that declares a folder take it, with its pending remarks and its port. It accepts folders outside your home, and any port from 1024 outside the agent's range.
- **Remarks on a site app** cannot be applied in Navigateur, since `sites/` is read-only there. Switch to Atelier to apply it.
