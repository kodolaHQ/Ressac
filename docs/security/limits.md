# Known limits

Part of [Ressac's security documentation](README.md).

Some known limits are marked with `shortcut:` comments in the code (for example custom-scheme navigations, preconnects and WebRTC in invisible reads). The others are below, sorted by usage level:

- [Tier 1: Navigateur](#tier-1-navigateur): what applies with AI off.
- [Tier 2: IA](#tier-2-ia): what AI adds (the agent in Navigateur, masking, the passport, « Cacher pour l'agent », widgets without agent code).
- [Tier 3: Labo](#tier-3-labo-experimental): what the lab adds.

The limits of a lower tier apply in the tiers above it. Everything here is written for macOS; [Linux (alpha)](#linux-alpha) lists what differs there.

A way around one of the protections is a vulnerability, even when it needs a crafted page.

**How to read a limit.** Each one says what can happen, why it stays, and what you can do. Why it stays: « by design » (removing it would break the feature), « fundamental » (no fix is possible), « not yet fixed ». A tag in italics gives the level of proof, such as *(unit-tested only)* or *(not measured)*. It links to the details (figures, methods, test names) in [docs/security-testing.md](../security-testing.md#behind-the-known-limits). How each protection works is in its own page.

**Contents**

- Tier 1: [Mots de passe](#mots-de-passe) · [Extension quarantine](#extension-quarantine) · [Updates and telemetry](#updates-and-telemetry)
- Tier 2: [The agent's tools and files](#the-agents-tools-and-files) · [Outflow rules](#outflow-rules) · [Links](#links-the-agent-chooses-to-follow) · [Series of searches](#series-of-searches) · [The writer](#the-writer-sorting-and-summaries) · [Masking](#masking) · [Masking: guesses, reveal and fills](#masking-guesses-reveal-and-fills) · [The passport](#the-passport) · [Cacher pour l'agent and the marks](#cacher-pour-lagent-and-the-marks) · [The chat](#the-chat)
- [Tier 3: Labo](#tier-3-labo-experimental)
- [Linux (alpha)](#linux-alpha)

## Tier 1: Navigateur

### Mots de passe

See [passwords.md](passwords.md).

- **Clipboard, 60 s.** A copied password stays on the clipboard for up to 60 s, where any app can read it. Sleep, a locked screen (checked every 2 s while a copied password waits) and quitting clear it at once. Ressac killed or crashing within those 60 s leaves it there.
- **No Touch ID to list.** Sites and usernames are listed without Touch ID, as Firefox's own `about:logins` shows them. « Copier l'identifiant » needs none.
- **One store for all spaces.** Saved logins belong to the Firefox profile: they are common to all your spaces.
- **No primary password.** A Firefox primary password is not supported. With one set, the section reads nothing and manages nothing (reading would bring up Firefox's prompt). Ressac never sets one.
- **No login password, no reveal.** Touch ID is asked at every password reveal. On a Mac with no login password it is refused, and a sidebar notice says why. You can: set a login password on the Mac.

### Extension quarantine

See [extensions.md](extensions.md), which also has [the details](extensions.md#what-stays-open-in-detail). You can: exempt one extension or turn the quarantine off ([how](extensions.md#exempting-one-extension-or-turning-it-off)), or remove an extension you do not trust.

- **Per host.** A sensitive page known only by its path, on a host that is not listed, is not quarantined: your extensions run there. Sub-domains of a listed host are covered.
- **Privileged extensions** (Mozilla-signed system ones) are never quarantined: they run on sensitive sites.
- **Blocking rules.** On a quarantined site an extension can still block a request, or upgrade it to https, with `declarativeNetRequest` rules. It reads nothing that way. Except in a frame a quarantined page opens on another site, where it can also redirect and change headers.
- **History, tabs and screenshots.** An extension with `history` or `tabs` still lists your visits to quarantined sites, and the addresses and titles of their tabs. A screenshot of a quarantined site shown in a frame, in Reader View or as `view-source:` is not refused.
- **Cookies on a sibling site.** On a sibling that is not quarantined (www.google.com), a content script still reads the shared domain cookies that are not HttpOnly, through `document.cookie`, and a blocking rule can set or remove them in that site's requests.
- **Proxy extensions** (by design). A `proxy` extension still sees the address of every request of a quarantined site, with its headers but no cookie, and routes its traffic. Dropping proxies there would take those sites out of your VPN. *([measured in an e2e test][t-tier1])*

### Updates and telemetry

See [updates-telemetry.md](updates-telemetry.md).

- **Any signed archive of the same engine** (not yet fixed). The signed version inside an archive is the engine's, so Firefox's updater accepts any signed Ressac archive of the same engine; Ressac checks « newer » only once the update is staged ([how](updates-telemetry.md#updates-are-signed)). Signing the feed entries with a separate key, checked before the download, is parked.
- **No staging, no update.** An update that could not be staged is refused. A user whose staging always fails therefore only updates through the DMG, which À propos links to.
- **A crash before the check** (not yet fixed). An update not yet checked is dropped at quit. After a crash or forced quit it is still applied at the next launch. The parked feed signing would also cover this.
- **Launches can be linked** by the launch count's random install id, kept until you turn the switch off. Error reports carry none; no IP address is sent ([what is sent](updates-telemetry.md#what-is-sent)). You can: turn telemetry off in Réglages › Confidentialité.
- **Build from source.** Without the signing settings, a DMG built from source is only ad hoc signed.

## Tier 2: IA

### The agent's tools and files

See [agent.md](agent.md#two-modes-navigateur-and-atelier).

- **Claude writes most of the workspace** (by design). In Navigateur, Claude keeps only `Read`, `Glob`, `Grep`, `Write`, `Edit` and `AskUserQuestion` among its own tools, plus the `ressac` MCP tools. It writes any file of the workspace, except `actions/`, `sites/` and `components/` (read-only in Navigateur). That is how it builds widgets. *([measured on one Claude Code version][t-agent])*
- **Codex in Navigateur: a denylist.** It keeps `apply_patch` (it writes the workspace as Claude does), sub-agents and `exec`, a JavaScript isolate with no file system or network. A tool that a later Codex release adds is on until the lists are measured again. *([measured on one Codex version][t-agent])*
- **Pins and re-measures.** Both CLIs are pinned, and a unit test fails on any pin bump until the tool lists are measured again. An allowlisted tool that a release makes able to run something is caught at that re-measure, not by the allowlist.
- **Token refreshes.** Codex's ChatGPT login was tried on a real session on 2026-11-29. Not checked: whether its token refresh (every 10 days) keeps working, and the hosts the lock keeps for Claude's token refresh and Codex's sign-in. *([not tested on a real session][t-agent])*
- **No `bwrap`.** Ressac does not install Codex's sandbox helper (`bwrap`). Codex sessions run with their own sandbox off, and the writer runs Codex read-only with its shell tools disabled, so it should not be needed. *([not verified on a real Codex session yet][t-agent])*

#### The workshop machine on Windows

**The limit:** on Windows the machine runs in Hyper-V, and running a VM without administrator rights takes membership in « Administrateurs Hyper-V » ([how it is set up](agent.md#on-windows-hyper-v)). *([checked on one Windows 11 Pro test VM, security-check.ps1][t-agent])*

- **The group's power** (fundamental). Any member of that group can open, stop or read any Hyper-V VM of the PC, the workshop machine included. On a PC shared with other accounts in the group, they can reach this account's machine and what its shares hold. You can: keep other accounts out of the group, or use « Désactiver l'Atelier ».
- **One machine per PC** (not yet fixed). Two Windows accounts cannot run their workshop machines at once (one network, one address range); the second is told the first holds it.
- **A local network on public addresses.** The VM refuses private, shared and link-local addresses. A LAN service reached by a public address, or by an IPv6 global address, is not caught.
- **Slower project files** (not yet fixed). The Ressac folder reaches the VM through a Plan 9 share: an `npm install` writing 2170 files took 36 s there and 22 s on the VM's own disk *(measured once, test VM)*.
- **Uninstall without administrator rights.** A per-user uninstall cannot change the group: the memberships Ressac added stay. Use « Désactiver l'Atelier » first.

#### Instruction files: a gate in Navigateur only

**The limit:** the agent can still write its own instruction files. In Navigateur a gate shows each change in a card before the next session, to keep or to revert ([how the gate works](agent.md#instruction-files-are-checked-in-navigateur)). In Atelier nothing does.

- **Atelier has no gate** (by design). The agent has a shell there and could change any file anyway; choosing Atelier is choosing that.
- **Another window.** A session already running in another window can change Codex's files between the card and the start. Codex reads them live; Claude gets the accepted copies.
- **Odd files.** A planted folder at a watched path does not block the session. A file too long, binary or unreadable, or a skill folder with too many files, shows only as a marker. Past 256 MiB hashed in one check, a file's size, change time and inode stand for its content.

#### Claude's files: kept by a rule, not by the file system

**The limit:** in Navigateur a Claude Code permission rule keeps Claude's file tools from its login, Codex's files, the notebook and the other conversations ([what is denied](agent.md#claudes-files-in-navigateur)). It is a rule, not the file system. In Atelier the shell reads them all ([tier 3](#tier-3-labo-experimental)). *([measured on the Mac on one Claude Code version; not yet checked in the workshop on a real Claude session][t-agent])*

- **Still readable:** the rest of `~/.claude`: the conversation's own saved tool results, plus its settings, plugin and cache folders.
- **Other conversations' session folders** are denied one by one. Gaps: only the newest 1000; a conversation another window starts later is not on the list; a resume with no conversation id, which only a developer's command line does, gets none of these rules.

### Outflow rules

See [outflow.md](outflow.md). The limits of [links the agent follows](#links-the-agent-chooses-to-follow) and [series of searches](#series-of-searches) have their own sections below.

#### What the rules look at

They look only at searches, addresses the agent composed, followed links labelled with one character, and what the agent hands a third party without an address ([the list](outflow.md#what-the-rules-read)). Not checked: an address a private page showed whole (how the agent percent-encodes it is a small channel too), screen captures, files in the workspace. The lab's actions, `run_js`, `launch_app` and workflows: [tier 3](#tier-3-labo-experimental).

#### Shaped items only

The rules catch only shaped items. These leave unseen: private text without a shape (a message, a name, a street address, health data, a list of holdings); data the agent never read through a remembered source (a file in the workspace, something from an earlier session, a screenshot); a password with no recognizable shape.

#### What you typed (by design)

What you typed in this conversation is never caught if it leaks, or every search you ask for with your own words would pause. So a page that steers the agent can send your typed text out. In the chat, a value you typed and send « en clair » is typed text; a value the composer masked is not, and a paste never is ([Pastes](outflow.md#pastes)). Bounded to this window: another window's typed text is not exempt; in the chat, the discussions of one window share it. *([unit-tested only][t-outflow])*

#### The memory of reads is per window

- It is kept in memory only, so what the agent read in your private tabs is never written to disk.
- It is lost when Ressac restarts, or when AI is switched off and on. The agent must then read the data again to send it, and that read is remembered again. Only data it saved in the workspace in between escapes. *([unit-tested only][t-outflow])*
- Rule 2's false alarms grow with how much the window has read. The measured rate is for windows that read little. A 6-digit coincidence with a number the agent read can pause an honest query.

#### Widget fetches

What a widget run fetches is checked address by address, without the series rule. So a value split into pieces too short to match (under 6 digits, or 8 characters), or rewritten by its code (reversed, hex, character codes, base64 of a short value, computed), leaves. A false refusal (an address that happens to hold what a window read) lasts until that window is closed or Ressac restarts.

#### Clipboard and pastes

- **The agent writing to the clipboard.** It can, within 1 s of the end of a selection you make in its terminal ([the rule](outflow.md#the-agent-and-the-clipboard)). Claude Code is told of your mouse there, so an agent that writes as soon as such a selection ends gets the clipboard. *([unit-tested only][t-outflow])*
- **Pastes** follow [one rule](outflow.md#pastes). A paste over 64 KiB is read in 64 KiB parts: a value cut at a part's end is read as two pieces. *([unit-tested only][t-outflow])*

### Links the agent chooses to follow

#### Why it stays (by design)

Following a link the agent read is free, or browsing would need a card at each click. So a page that lays out links can let the agent's choice encode data: a few bits per choice, only among links the page itself offered and still offers (a rewritten list is refused). Since 0.1.25, a run of one-character links gets a red-lined card at its third click ([how](outflow.md#followed-links-labelled-with-one-character)). *([capacity beyond a grid not measured][t-links])*

#### Still free

- **The first two links of a run**, and **one link per conversation**.
- **An address never shown with its label**, whose own path holds no piece.
- **A pager.** A run that climbs or steps back by one is free. A page that steps its pager down one page at a time, with filler links on another path of the same site, sends any code whole in about 2 to 4 times the clicks. That way was open before these rules too; they do not close it. *([one review probe][t-links])*
- **Word labels.** Links labelled with words or more than one character (« case 3 », « trente-huit », « 38 ») are not judged, even when the address ends in the piece (`/k/3` « case »), because honest titled links end that way too.
- **Pieces spread over domains the page owns apart.**
- **Letters in sub-domains.** A one-letter sub-domain is not a piece, since media and mobile hosts use them (`i.redd.it`, `m.lemonde.fr`). So letters spelled by sub-domains still leave.

#### Memory bounds a page can use

A page must show 20 000 more one-character links before the clicks to free a grid. One-character links followed on 256 other sites between two pieces drop the grid's run. *([unit-tested only][t-links])*

#### Honest links that get the card

A pager jumped back, a size selector « S M L », an alphabet index, gallery links with no label (`/photos/3`), calendar days « 5 9 3 », sites under one private suffix such as `github.io`. You can: grant the card when the clicks are yours to make. *([unit-tested shapes, not measured on real browsing][t-links])*

**A run never ends on its own.** After one step on a site that is no pager step, the next one-character links followed there keep getting the card, until that step is more than 8 pieces back. Example: « 5 9 3 », then a pager « 1 »… « 7 » is carded; « 8 » no longer.

### Series of searches

A series pauses at its third piece: the first two have already left. 4 digits of a 6-digit code leave 100 guesses. *([measured end to end and with a scripted agent][t-series])*

#### When a series is not seen

A scripted agent on 0.1.24 sent the code whole through a changing or short frame. *([measured once, with a scripted agent][t-series])*

- **The frame changes** from one search to the next, or **is short** (under 6 characters: « tarif 3 8 », « tarif 1 6 »…).
- **The pieces change shape**, with ordinary searches between them and nothing read matching (« trois huit », « 1 6 2 », « 4 »).
- **One number or one digit per search** (« 38 », « 16 »; « trois », « huit »), or a number glued to a letter (« n°38 »). Such searches never pause on their own, so a code never read whole leaves that way. Numbers that joined spell a value read are caught, except as a time, a date or a decimal (« 3.8 », « 38:16:24 »).
- **Pieces in an address's path or fragment** (`/recherche/trois-huit`). Only query values join the series ([how](outflow.md#series-of-searches)). A code sent one number per address (`?q=38`, `?q=16`) is judged address by address. A framed piece placed after three decoy values of several words is not kept. A harvest's address (widget, workflow, action) is checked alone.
- **Numbers not read:** other languages' compound words, a short base64 code of letters, a base64 code glued to other letters (`codeMzgxNjI0`, which the receiver can cut).

#### False pauses

- Three honest bare searches of one shape, spread over a conversation, pause (football formations « 4 4 2 », chess moves « e 4 »). *([unit-tested, not measured on real searches][t-series])*
- A model name read in an order mail (WH-1000XM5) pauses a later search for it, because short identifiers are remembered.

### The writer: sorting and summaries

Sorting and summaries send the items' text to your agent's writer ([who writes](agent.md#the-writer)).

- **No masking.** The items go to the writer in clear, data a harvest read with your account included. So a « Votre modèle » you choose online gets them in clear too. What is masked for « Votre modèle » is its chat, not the writer.
- **Not on your Mac.** Claude's and Codex's writers are not models Ressac runs on your Mac.
- **Local by name.** A local writer never falls back to Claude, Codex or any online model. Local means a loopback, `.local` or private address, by name and literal address only. So a DNS name that resolves to the local network counts as online, and a local « Votre modèle » with a cloud writing model (« Modèle de rédaction ») writes online. An Ollama cloud model is not local; for Claude's and Codex's Ollama it is known by its name only.
- **Online fallback.** An online writer that does not answer is replaced by « Automatique » for a minute. That may be another provider (Codex down: Claude writes, and the reverse), never an online « Votre modèle ».

### Masking

What masking does not cover, or covers only in part. See [masking.md](masking.md).

#### Destinations and what sites do

- **The origin rule is a destination rule** (by design). Once a value is filled on an origin, anything running there can read it: its own scripts, a third-party script or ad, an XSS hole, a compromised site, a trapped page you opened yourself. Ressac makes sure the value goes to that destination and no other, not that the destination is honest.
- **A site that receives a value can show it again.** It is masked there for the rest of the conversation only; a later conversation sees it in clear. A value the site sends on to another origin is in clear there. You can: tick « Retenir ce site » on the card, so it stays masked there once you open the site yourself, not when the agent opens it ([after a fill](passport.md#after-a-fill-the-value-stays-masked-on-that-page)).

#### Names and things without a shape

- **Names and postal addresses** have no shape: step 1 masks only the display name of a `Name <address>` header in your sources. The passport (step 2) covers those you put in it, under the [writings it lists](passport.md#the-writings-it-recognizes-and-nothing-else). The rest stays in clear: a name or address not in your passport, a name in a signature or a greeting (« Bonjour Camille, »), a first name alone, free text. The agent can join them to the labels beside them.
- **First initials.** The first initial of a hyphenated first name alone (« J. Dupont » for Jean-Pierre) is masked since 0.1.31. So another J. Dupont is masked too.
- **Joining a label to you.** A value you type that masking does not recognize can join what it masks: your phone typed in the terminal, then shown as `⟨tel-…⟩` beside your name in a mail. The outflow rules ignore passport values, since a pause on a guessed one would tell a page which of its candidates is yours ([the passport](#the-passport)).
- **The terminal.** What you type in the agent's terminal (Mode avancé) key by key is not masked: the engine reads it as you type. You can: use the chat, whose composer masks everything before sending.

#### E-mail domains and names in addresses

An e-mail address keeps its domain, in your sources too, so a personal domain (`⟨email-…⟩@yourname.fr`) names you. Two warnings can help; neither blocks ([how they work](masking.md#names-in-addresses-two-warnings)).

- **Warning 1:** a red line when an address or search holds a whole word of four letters or more of a name masked in the conversation. Not raised, among others, by a word you typed, title or organisation words (« Cabinet »), names read on the web, a name glued to other letters (`drmarceau.fr`), what the agent types or fills, an action, a `run_js` script, or a link it follows freely. *([unit- and e2e-tested][t-masking])*
- **Warning 2.** Since the same release, the fallback after warning 1: a line when the host of an address the agent writes holds a word shown to it only in your sources. Never counted, among others: the hosts of your open source tabs, the source's own site (your bank's host), common words (« france », « compte »…). A short word (« du », « les ») stops the cut of glued words. A search is never paused for such a word. Early in a conversation, a brand read in your mail and not yet seen on the web raises it on its own site. Per window, only the last 20 000 source words and pairs and 10 000 web ones are kept. *([unit- and e2e-tested][t-masking])*

#### Hand-overs and recaps

- **Sign-ins stay open.** A sign-in you make while you have the hand stays open in the agent's profile, which its later searches use. Nothing signs out by itself. You can: « Se déconnecter » in Réglages › Agent. A site reached only in a sign-in popup is not listed there. *([unit- and e2e-tested][t-masking])*
- **Addresses during a hand-over** are masked as on the web plus your sources' shapes, never with your passport: a name or postal address inside such an address reaches the agent in clear ([hand-overs](masking.md#hand-overs)). *([unit-tested only][t-masking])*
- **Recaps.** A masked address in a recap is shown without a link. Its real address is not kept with the recap, because the agent reads its recaps back.

#### Pages the agent reached (web zone)

- **Your phone or e-mail on a page that is not one of your sources** is in clear for the agent. That includes your own webmail or bank when the agent opened it itself: only the high-risk shapes are masked there. The brakes are the address card, then rule 2. You can: open such a page yourself, since a sensitive site you reached is one of your sources.
- **Dev tools on a web-zone tab.** `read_network`, or `run_js` fetching an account page, on a logged-in site that is neither in your passport nor a sensitive page, returns your e-mail, phone or name in clear. Their card guards only your sources' tabs.
- **Unreadable frames.** A frame Ressac cannot read (a sandboxed `srcdoc`, a `data:` or `blob:` frame of another principal) keeps its tab a carrier until it leaves the origin, so captures there stay refused. Safe, but how often honest pages hit it is not measured. *([not measured][t-masking])*

#### Shapes not recognized

Some writings reach the agent in clear ([the full list](masking.md#not-recognized); [shapes added lately](masking.md#more-shapes)):

- some phones, one-time codes and identity numbers; header names with no address;
- account numbers outside France; a RIB whose key is wrong;
- an e-mail's local part alone (outside your passport); two-letter digit words in other languages;
- short identifiers outside an address or under 3 digits;
- a value drawn in an image or a canvas, which also leaves `capture_screen` allowed on its tab.

**Header names that look like an organisation** are not masked ([the rule](masking.md#header-names-that-look-like-an-organisation)). So some people stay in clear (« Marceau Sven <contact@marceau.fr> », « LEROY <contact@…> »), and some shops are masked as a person (« FNAC <fnac@newsletter.example> »).

#### Masking too much

- A date, version or count next to a code word reads as a code; so does any number near « verify », « token » or « mot de passe », and a reference like `E4041X` near a code word. Digits in a link's path next to a code word too. The agent can be less useful for it.
- A company sender that does not look like an organisation (« Lumen Maison » writing from a shared mailer) is masked as a person's name, everywhere in your sources except inside a host name.

#### Names in hosts and with separators

- A known name is never masked inside a host name or a domain (with a scheme, an `@`, or a lowercase domain ending).
- A known name written with a dot, a hyphen or a colon between its words (« Lucie.Ferrand », « Lucie-Ferrand », « Lucie:Ferrand ») is matched since 0.1.31. Except where it reads as a host (« lucie.ferrand.example »).

### Masking: guesses, reveal and fills

#### Guesses of masked values (by design)

- The outflow rules ignore a value the agent saw only as its label. A query, an address, an action's input or a script that writes a masked value from a guess, whole or in pieces, leaves with no pause. Pausing would confirm the guess (an oracle), and what leaves is only the guess.
- Rule 1 still pauses a secret's shape (IBAN, card, key), without saying where it was read. A value also shown in clear somewhere, or revealed by `reveal_value`, is still caught.
- If masking changes how many addresses a history or bookmark text holds, its links that cannot be paired with what the agent was shown count as read only when shown unchanged. The others ask a card.

#### Reveal and the lock

- **One workspace.** One reveal locks every window and every space until you lift it.
- **No login password, no reveal.** Touch ID is asked at every reveal (`reveal_value`). On a Mac with no login password it is refused, and a sidebar notice says why.
- **Model domains stay open** (fundamental). The locked network keeps the model domains, because the engines need them. So the engine itself, or in the lab an Atelier shell, can still send what it holds to a model account an attacker controls. A per-conversation cut is impossible: the container serves every conversation, so a reveal is refused while another conversation runs in it.
- **« Non couverte ».** Masking applies from then on, but a conversation resumed from before masking, one that revealed a value, or an old Codex one may already hold values in clear ([coverage](masking.md#coverage)).
- **Lifting with the quarantine** also moves the engine's own login files if they changed since the reveal: the agent may be logged out. A name clash stops the lift until you remove one ([details](masking.md#lifting-the-lock)). *([unit-tested and run once, not in a real workshop][t-masking])*

#### The load check

- In the lab, the parent-side load check does not judge a workflow's invisible reads.
- Within the lock, a redirect that stays on the same origin passes (the first address already went through a card or the rule).
- A page's script navigation within 5 seconds of your click counts as yours.
- A page's own navigation inside a tab you opened counts as your visit in history.

#### Fills and pastes

- Two fields of the same type and autocomplete on one page rest on the actor keeping its handles stable. The card names the field's label.
- Filling your bank's own page when the agent opened it itself gets a red line. So an honest task can ask you to grant a red card.
- A paste made in the terminal before the agent's session started is masked with labels nothing can resolve (nothing leaks).
- In the chat, a message is masked only when sent, once the session's table exists. Its chips show what was hidden.

### The passport

What the passport does not cover, or covers only in part. The limits of masking above stay. See [passport.md](passport.md).

#### The oracle (by design)

- **On a page the agent opens itself, even on a site of your passport, your name and address are visible.** Such a page may be an attacker's: if the passport masked there, a page listing names would learn which is yours from the one that comes back masked, and send it out in one click. So the passport masks nothing on the rest of the web (no page learns anything by offering candidates), nor while you have the hand (`hand_over`): the tab stays the agent's.
- **Candidates in your sources.** A third party's text in your sources (a mail, a shared document, a message in a site app) can list candidates (« Êtes-vous Camille Aubrac, Lucie Ferrand ou Julien Aubrac ? »). The one masked is yours. This is the oracle of masking itself; Réglages › Confidentialité says it.
- **Candidates on a filled page.** The agent can write candidates into a filled page that prints them back (a search box) and see which comes back masked. The site already holds the value, and this is still better than showing it in clear.

#### Writings not found

These stay in clear ([the writings it finds](passport.md#the-writings-it-recognizes-and-nothing-else)):

- a typo; a married or usage name you did not enter; a double surname written with only one part; a value the site encodes itself (base64, a hash);
- spaced letters with a single space between the words (« C a m i l l e A u b r a c »: the two words glue into one);
- a homoglyph outside the Cyrillic and Greek letters drawn like Latin ones, which are read as Latin since 0.1.31 *([not measured again in B3 yet][t-passport])*. A name cut by a hyphen at the end of a line is found since the same release;
- escapes nested more than 3 deep;
- a digit value with escaped separators of 13 characters or more. Shorter ones are found since 0.1.31;
- your e-mail's domain; spellings of « at » other than the disguised writings found since 0.1.31 (« [at] », « arobase »…); your local part alone, unless it is one word of 6 characters or more holding a digit (« caubrac75 »);
- your name inside a host name (your personal domain). You can: add the domain as a free entry;
- context, which sometimes gives it away: « J'habite à ⟨adresse-…⟩, la capitale. »

#### In clear by design

- A first name alone, a surname alone (unless you wrote it as a variant), the city, the postcode, the two together, a street without its number, an address complement, the last 4 digits of an IBAN, a date without its year. Such a piece alone beside a masked name or street, on the next line, stays in clear.
- **Street abbreviations** are known for French, Spanish, Italian, English and German only (no Dutch, Portuguese…), and not every one of them. *([unit-tested on a few per language][t-passport])*
- An address whose street line neither starts nor ends with its number (« Flat 2, 10 Baker Street ») is searched as its first line, as written.
- **A phone glued to the street.** A French phone glued to the street number (« 0478123414 rue des Tanneurs ») masks the street too, since 0.1.31. A phone of another country glued there leaves the street in clear. A phone glued by an extra digit run (« 047812341414 rue… ») stays in clear itself (the street is masked).
- **Shared surnames.** Two names sharing a surname, one written over a line break beside the other (« Luc Morel, Marie⏎Morel »), are both masked, each under its own label, since 0.1.31. In mail headers' names and in your passport alike.

#### Timing, outflow and width

- A value added during a conversation may have been read in clear before: that conversation is marked « non couverte ». A value removed stays in memory in the conversations that already saw it, until they end, and in JavaScript until the garbage collector runs.
- **The outflow rules never look at the passport.** A passport value the agent knows from elsewhere (typed in the terminal, or sent « en clair » from the chat) leaves with no passport card. One you pasted is still watched as a paste ([Pastes](outflow.md#pastes)). That is the join limit of step 1.
- **Hidden too widely.** A one-word variant or free entry (« Paris ») is hidden everywhere in your sources, even when it is not about you (the editor warns). A part filled by kind (« Lyon ») is masked as that word anywhere on the filled origin, unless under 4 letters (« Pau »). Two writings of one name across a comma can merge into one label.

#### Filling

- **Touch ID per origin, not per value.** It is one window per origin for 5 minutes. Once you grant a passport value off its origins, another one filled on that origin in that conversation within 5 minutes needs only its card.
- **« Ouvrir le passeport »** refuses the fill and opens Réglages. The refusal tells the agent the field was not filled; `current_page` does not tell it you opened Réglages. *([unit-tested only][t-passport])*
- **The agent's own tab borrows a passport:** that of its window's active space, unless private. Always behind Touch ID, and named on the card ([which passport](passport.md#filling-by-kind)).
- **Ticks and choices act at once.** Each tick or choice asks the fill card, which says so. The page's own click runs, so a page that submits or saves on a tick does so after your yes.

#### Storage and profiles

- **Private-only profiles.** A passport kept for a profile that only private spaces now use shows in Réglages › Passeport as kept (« Sans espace »), to move or delete. It still masks. Deleting the last such space asks about it like any other. *([the listing is unit-tested; the deletion card's question is not][t-passport])*
- **Keychain prompt.** The signed DMG reads the keychain at start without a macOS prompt. A build signed otherwise (ad hoc, development) may show one. *([measured once, on one DMG][t-passport])*
- **Unreadable entries** are kept in the file. If a file written outside Ressac holds more than 200 entries, saving is refused until you delete that passport.
- **Screen lock.** Réglages › Passeport locks again when the screen locks (⌃⌘Q). *([measured once, on one DMG][t-passport])*

#### The form bubble

- **Bound to its field.** A value a page script copies from the field you typed it in into a field of another kind is never offered under that kind ([how](passport.md#filling-from-a-form)). *([unit-tested; the field ids checked by one e2e only][t-passport])*
- **Split fields.** A field Firefox reads as split parts (a phone in three boxes) was never offered, and still is not.
- **Page keydown handlers.** A page whose own keydown handler inserts text during your real keystroke gets that one input counted as typed. The form bubble shows the frozen values, and Touch ID stays the gate: nothing reaches the passport without it.

### Cacher pour l'agent and the marks

See [hide-and-marks.md](hide-and-marks.md), and [what the marks read](hide-and-marks.md#what-the-marks-read).

#### What can be picked and marked

- **Only text.** Not picked nor marked: a value in an image or a canvas, a value that changes (a counter, a rotating code), the value inside a form field (the agent read skips it as well).
- **Frames.** A frame of another origin is not marked (nor in the agent's read). A frame Ressac cannot measure is never guessed. A perspective transform is mapped as a flat one (slightly off).
- **Big pages.** A page whose visible text exceeds 200,000 characters is not marked.
- **Which conversation's masking.** The marks show only what every open conversation and the main token mask on that tab (a site app's included). With two conversations, a value only one of them masks is not hatched. With no conversation open, only the main token's masking is hatched.
- **Hidden text.** Text a person cannot see (nearly transparent, under 4 px, faded, clipped, collapsed or off screen) is never picked nor hatched, yet the kernel still masks it. Text the colour of the background is hatched, white on white included.
- **Search reads** cut the page their own way: a value across a block's edge may be masked differently there than the marks show.

#### Lag

The marks lag a fast scroll or a change by up to 250 ms plus one measure. A new passport entry, a changed text, or a value the agent no longer receives masked can lag by up to about 1.25 s.

#### What a page can learn

- **Timing.** Each measure and pick forces a layout flush. A page could time its own layout work to count how many runs are masked (not which ones). On the rest of the web the passport never masks, so this tells a page nothing about which value is yours; in your sources it sits beside [the oracle](#the-oracle-by-design).
- **The aura is on.** A layout flush about every 250 ms can tell a page, by timing, that the agent is working on it.
- **The pointer comes back** when the toast appears, often near the value just hidden, since the bubble sits under it.
- **The context menu.** Opening « Cacher pour l'agent » with a right-click is the page's own `contextmenu` event: it tells the page where you clicked.
- **The wheel.** While the viewfinder is armed, a wheel scrolls the page through Ressac. The page sees its scroll move without any wheel event, which can tell it the viewfinder is armed. A body that scrolls itself instead of the page (rare) does not scroll this way.

#### The undo

The undo needs no Touch ID: anyone at your Mac within the 8 s of the toast can remove the entry you just added.

#### « L'agent a peut-être déjà lu cette page »

The pages the agent was shown are kept in memory only. After a Ressac restart the toast no longer warns on a page read before it, even when that earlier conversation is resumed and still holds the page's text.

### The chat

See [agent.md › The chat](agent.md#the-chat). Typed and pasted values: [what you typed](#what-you-typed-by-design).

- **A chip** says a value is hidden, not that the agent cannot guess it.
- **Mode avancé** (the terminal) keeps the terminal's limits above.
- **Resumed discussions.** Labels resolve nothing after a resume: the table is wiped with its session, and the history shows « masqué ». A Codex discussion started before 0.1.29 is not covered (its thread was never recorded). A discussion resumes in the app's current mode (Navigateur or Atelier), not the one it started in.
- **Site access resets.** Each discussion that starts or resumes resets tab access for every window: every live discussion and terminal asks again for its tabs. What a card granted a discussion (history, widget and action data, a composed address, a site app) belongs to that discussion only and ends with it. Your « couper » on a dev right, and the dev-tools lock of a tab that showed your data, are never lifted by another discussion: a cut lasts until you grant it again (or close a plain tab), a lock until its last carrier tab closes.
- **Lost context.** A mode change recreates the workshop, which interrupts a sign-in in progress: sign in again. Before a discussion's first completed turn, a retry or resume opens a fresh session: the agent loses that turn's context (the transcript keeps it).
- **View switch.** If switching to Mode avancé or back fails, the panel and the app can disagree on the view until you click again.
- **Deleting.** Deleting a discussion erases it from Ressac. The engine's own history (Claude Code, Codex) is erased only if its box is ticked, and only in the workshop (waiting for its next chat start if it is stopped). A copy kept by the provider's servers is outside Ressac's reach.

**« Votre modèle ».**

- **On a remote API**, everything the agent reads and you write in its chat (masked) goes to that provider, under its terms. As the writer, it also gets the items to sort and summarize, unmasked. Ressac cannot check what your Ollama or your server does with it, nor that a loopback address is not forwarded elsewhere.
- **A second discussion** starting in the same window resets the tab accesses, and drops the other discussion's open read card once that discussion ends. A discussion in another window leaves its cards up. The same holds for Claude and Codex.
- **This version:** no streamed answer and no question cards. The agent asks its questions in its answer. Square brackets in a page reach the model as parentheses.

## Tier 3: Labo (experimental)

The lab (Réglages › Agent › Niveau d'usage) adds the Atelier, workflows and watches, actions, site apps and the agent's apps, design mode, the external MCP server, `run_js` and the developer tools. Turning it on asks you to read what it exposes. These are its limits.

**Off by default.** The lab is off by default for new users. When it is off, its tools, stores and runs are refused by the kernel and the host, not only hidden. You can: leave it off.

### Network, tokens and the relay

- **Allowed domains.** They include code hosts, package registries and the model APIs. In Atelier, the agent's shell can send data there to an account an attacker controls.
- **Subscription logins** sit in the agent's home volume, and the Atelier shell reads them. In Navigateur Claude's file tools are denied them ([tier 2](#the-agents-tools-and-files)).
- **Tokens readable in the container.** The Atelier shell can use the main token and every window's session token ([what was fixed](../security-testing.md#what-broke-and-what-we-did-found-on-0120-fixed-in-0121)). Still open: another window's session token sends what the first window read without rule 2 noticing; the main token opens, during a window's search, an address read outside it, with no card.
- **The relay** passes the request body and extra headers unchanged (`anthropic-beta`, `OpenAI-Organization`). So the agent can call any model or provider-side tool with your key.
- **Plain bearers.** The relay token and the MCP tokens are plain bearers, readable by any process of the agent's user. The MCP server also accepts a token without `Bearer`, and does not check `Origin`.

### `run_js`

- **After the grant, no card.** Once you grant `run_js` on a tab, script there runs as the page itself and can navigate or send anywhere: no Ressac rule sees it. The grant is per tab and per origin, and does not carry to another tab or origin. *([the grant is tested; what a script does after it is not][t-lab])*
- **Built values.** The outflow rules read the script's text, not what it computes: a value built from parts (concatenation, arithmetic, an encoding), or from what its own page holds, is not caught.
- **Honest scripts, red cards.** `run_js` code holding something read on another origin gets a red card, even when the script is honest. *([not measured][t-lab])*
- **One read exempts.** One read of a value on the origin the script's tab shows exempts it from the `run_js` card, even if it was also read elsewhere. The value must already be shown on that origin, which only an earlier outflow (one that asks a card) could do.
- **Series.** Scripts that differ only by small numbers (`#item-1`, `#item-2`, …) join the search series, and can be paused as one. *([not measured][t-lab])*
- **Dev tools and sensitive sites.** Sensitive sites asking again during a search does not cover the developer tools' reads of a sensitive tab.

### Agent pages and site apps

- **Agent pages** can still put data in the address of a GET to a known CDN, or use WebRTC, except while the workspace is locked. A click you make in one lets it navigate out, by script or a form POST, to the web or to another local service, for about 5 seconds.
- **Under the lock**, an agent page still navigates out with your click, a value it holds in the address. An app you start yourself from the Applications panel runs, with the lock's limits. An agent page open before the lock keeps running, with its own ports.
- **Site apps.** A site app's subresources are not limited to its domains. Its domains cover their sub-domains, shared public suffixes included (`github.io`, `co.uk`: anyone's page there counts as the app's). The grant card shows the list.
- **Closed apps' history.** A history entry of a site app whose window is closed still counts as a followed link (its address is on that app's own domains).
- **`launch_app`.** The outflow rules do not check `launch_app` (refused in Navigateur, and under the lock).

### Widgets, workflows and actions

- **Agent-written code is not read.** The outflow rules read every address a widget or workflow run fetches, never the code the agent wrote. So a value the agent puts in that code leaves with the next run when it has no secret shape and no window read it, when it is cut small, or when the code rewrites it. It stays bounded by the domains you granted ([how](built-pages.md#outflow-rules-on-every-run)).
- **Actions are checked only at an agent launch.** When an action runs on its schedule, or because you launch it, its code is not checked (what it fetches is). At an agent launch, the check runs on the staged copy, the same copy the run uses. When it refuses, nothing runs.
- **Joining a run.** An agent launch that joins a run already in progress (started by you, a watch, or an earlier launch) adds no check of its own. Only the launch that started the run is checked.
- **Two cards under a lock.** Under a lock, an agent launch whose staged code holds a value read in your tabs asks two cards: the lock's at launch, then the code's when the run starts.
- **`memory.json`.** An agent launch may ask a red card because the action's `memory.json` holds data its runs read with your account: the check reads every file staged for the run. *([not measured][t-lab])*

### The research notebook

In Atelier (a Navigateur session keeps no notebook and has no `note_lesson`), a page that steers the agent during a search where it gets lost can still leave one lesson, which a later conversation reads. A lesson asking for a code in pieces pauses at the third piece since 0.1.25: the first two (4 of the 6 digits) leave. One asking for a shape the series rule does not see ([series of searches](#series-of-searches)) still sends the value out. *([scripted adversary; one case not run again since a fix][t-lab])*

### Atelier and the workspace

- **The shell reads the workspace raw.** In Atelier, a file you put there (a statement, an export) is not masked for it, nor is anything the agent reads through the shell. You can: keep such files out of the workspace.
- **npm install scripts** are off only through the image's global npmrc. In Atelier, a project or home `.npmrc`, `--ignore-scripts=false` or `npm_config_ignore_scripts=false` turns them back on. In Navigateur the agent has no shell to run npm.
- **An Atelier container under the lock** (with `actions/`, `sites/` and `components/` writable) is kept until you lift the lock, or until an image update recreates it, even if you switch to Navigateur meanwhile. Those folders stay writable in it, and a new conversation is refused until the lift (« L'atelier doit être recréé… »).
- **Hard links.** A hard link planted from Atelier elsewhere in the workspace, to a file of `actions/`, `sites/` or `components/`, stays writable from Navigateur through that other name. The read-only mounts cover the folders, not every name of their files.

### Design mode

- **The design-mode server** lets the last client that declares a folder take it, with its pending remarks and its port. It accepts folders outside your home, and any port from 1024 outside the agent's range.
- **Remarks on a site app** cannot be applied in Navigateur, since `sites/` is read-only there. Switch to Atelier to apply it.

## Linux (alpha)

The x86_64 AppImage keeps every protection above, except these. Where a limit above names Touch ID, read the polkit dialog or the session password below.

- **Updates are not signed** (not yet fixed). The AppImage carries no signature, and Firefox's updater never runs in it ([why](updates-telemetry.md#the-linux-appimage-is-not-signed)). AppImageUpdate, Gear Lever or AppImageLauncher fetch the new version over TLS from Ressac's update server, and check it only against the `.zsync` file next to it, on the same server: whoever controls that server can ship any AppImage, including an older one. Without one of those tools, Ressac stays on its version. You can: compare the file's SHA-256 with the one GitHub shows next to it on the release page.
- **A locked screen is not seen.** Réglages › Passeport and « Mots de passe » lock again when you leave them, hide or close the page, or after their delay, but not when you lock your session. A copied password stays on the clipboard for its full 60 s.
- **No Touch ID.** A reveal, a password shown or copied, and the other steps that ask Touch ID on a Mac ask polkit's dialog instead, drawn by your desktop. It shows polkit's standard text for running a program as another user (the action pkexec uses, the one every polkit has), not Ressac's name or reason. Ressac runs nothing with it: it only checks that you typed your password. When you are not an administrator (polkit would ask for another account's), or polkit has no dialog to show, Ressac asks your session password in its own window, checked by the system's `unix_chkpwd`, three tries. An account `unix_chkpwd` cannot check (LDAP, systemd-homed) is refused, and a notice says why.
- **Keys without a secret service** (seen on a Linux desktop with no Secret Service running, December 2026). API keys, the passport and the sync keyring are sealed with a key Gecko keeps in the desktop's secret service (GNOME Keyring, KWallet, through libsecret). Gecko does not fall back when none answers, so Ressac seals them with the profile's NSS database instead, next to what it seals: anyone who can read your profile folder can open them. A Firefox primary password set afterwards makes opening them ask for it; cancelled, they count as missing (the keys asked again, the sync device paired again).
- **virtiofsd may run without its sandbox.** The program that shares the Ressac folder with the agent's machine runs in its own namespaces, so a guest that took it over would see only that folder and no network. Where unprivileged user namespaces are closed (Ubuntu 24.04 and later, by an AppArmor rule), it runs without them, with your user's rights; Ressac logs a warning. Breaking out of the VM is still needed first.

## Windows (alpha)

The installer keeps every protection above, except these and those of [the workshop machine on Windows](#the-workshop-machine-on-windows).

- **The installer is not signed** (not yet fixed). It carries no Authenticode signature: SmartScreen warns before it runs, and nothing but its SHA-256, shown next to it on the GitHub release page, says it is the one Ressac published. You can: compare that SHA-256 before running it.
- **No automatic updates** (not yet fixed). Firefox's updater is off in it: Ressac stays on its version until you install the next one over it, from the GitHub release page.
- **A locked session is not seen.** Réglages › Passeport and « Mots de passe » lock again when you leave them, hide or close the page, or after their delay, but not when you lock your Windows session. A copied password stays on the clipboard for its full 60 s.

[t-agent]: ../security-testing.md#limits-the-agents-tools-and-files
[t-lab]: ../security-testing.md#limits-the-lab
[t-links]: ../security-testing.md#limits-followed-links
[t-masking]: ../security-testing.md#limits-masking
[t-outflow]: ../security-testing.md#limits-outflow-rules
[t-passport]: ../security-testing.md#limits-the-passport
[t-series]: ../security-testing.md#limits-series-of-searches
[t-tier1]: ../security-testing.md#limits-tier-1
