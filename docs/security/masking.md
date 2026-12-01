# Masking (step 1)

Part of [Ressac's security documentation](README.md). Next: [the passport (step 2)](passport.md). Limits: [Known limits › Masking](limits.md#masking).

The agent can use your identifiers without knowing them. Where Ressac recognizes one, the agent gets a label instead: `⟨iban-k3x9p2qa⟩`, a type and 8 random characters. Ressac itself puts the real value back when it fills a field, with your consent. An agent that never saw a value cannot spell it, split it or click it out.

Masking does not hide content. Amounts, dates, and the text of mails, messages and documents stay visible to the agent. They stay under the [outflow rules](outflow.md) and the cards, which stay in place as a net.

## Every MCP result goes through the masker

`packages/kernel/src/mask/`, wrapped in `packages/kernel/src/mcp/server.ts`.

- Text, errors and structured content are masked before they reach the agent.
- A test fails if a registered tool escapes it. The exemption list is empty.
- What Ressac writes into the agent's terminal itself is masked too: a ⌘T request and the other prefills.

## Two zones, never one label across them

### Your sources

What counts as your sources:

- a tab of a sensitive site that you reached yourself;
- your own history and bookmarks;
- site app memories and tweak errors (until the agent navigates in the app);
- what a widget or action that reads with your accounts returns (its data, runs and errors).

What is never a source:

- a page the agent opened, navigated to, or reached by a redirect from its navigation;
- a tab once the agent navigated it, until you open an address there from Ressac's own interface (a click inside the page restores nothing);
- a tab you hand over to log in;
- a site app with an agent-written tweak that holds script.

The agent's visits are marked when history records them.

In your sources, every recognized shape is masked:

- verification codes near a code word;
- IBANs, cards (Luhn), social security numbers, identity numbers;
- keys and tokens;
- a French account number after an account word;
- a password written after « mot de passe : »;
- phone numbers and e-mail addresses;
- the display name of a `Name <address>` header (as `⟨nom-…⟩`), unless it looks like an organisation.

An e-mail keeps its domain (`⟨email-…⟩@impots.gouv.fr`), so the agent can still judge a sender.

A tab is masked as the page Firefox actually read. A tab that moves within its site while its access card is up, or during the read (to `/compte/…`, say), is judged again where it is (unit-tested).

### The rest of the web

Only the high-risk shapes are masked there, whoever they belong to, so masking one tells a page nothing: IBANs, cards, social security and identity numbers, keys and tokens, verification codes.

Phone numbers and e-mail addresses stay in clear there (a plumber's number, a sender's address).

### Two labels for one value

The same value seen in both zones gets two unrelated labels. So a page that prints « line 381624 » cannot make that line carry your code's label.

## Variants are matched

A variant left in clear beside its label would give the value away. So these are matched:

- spaces and dashes; `+33`, `0033` and `(0)`; case;
- digits of other scripts and full-width digits (NFKC);
- percent-encoding;
- numbers written in French or English words, compound numerals included (« trois cent quatre-vingt-un »).

A name is matched across accents, case, reversed order, a comma form and an initial. Never as a first name alone.

## Labels belong to one conversation

- Label ids come from a cryptographic generator. A new conversation draws new ones.
- Each conversation's table is tied to its session token and wiped when the conversation ends. The main token resolves none.
- A `⟨` or `⟩` coming from a page is replaced by a look-alike before masking. Only labels issued in this conversation are recognized. So a page cannot plant one.

### A label the agent writes

A label the agent writes into a search, an address, an action's input or a `run_js` script is never replaced. It leaves as written, and Ressac shows you a card before it goes.

Exception: an address on a site whose labels in it all stand for that site's own values (read on its pages, never your sources). Its token goes back to it.

### Masked addresses, opened by handle

An address that holds an identifier is masked too. The agent opens it by its link number, or by giving back the masked address whole, as an opaque handle. The page it opens that way prints the handle as its address.

**After a load from a handle.** Once a load from a handle has gone out (a site app sent there, or a load that fails after leaving, included), on each origin it went to (its own, and one a redirect you granted led to), every text shown has the values it carried replaced by their labels, taken from the label table. Texts shown:

- a tab's title, state line, text and tab list line;
- `read_pages`;
- history and bookmark lines;
- the path you followed during a hand-over.

How values are found:

- in any case, as written, percent-encoded, or with `+` for spaces;
- an e-mail's local part alone too, from 6 characters;
- a value under 6 characters only as a whole word. A value under 6 characters glued to « - », « _ » or « . » (`MR-4821`) is not relabelled: the whole-word rule keeps dates and prices intact.

The links listed with such a page are relabelled the same way, whatever their site. A page without a title, which Firefox titles with its bare address, no longer gives the value back.

A handle only shown, or a redirect refused, changes nothing there. So a page printing guesses learns nothing (unit- and e2e-tested).

A recap is not relabelled: the agent writes it from what it was shown.

**Where a handle may go.** Opening a handle sends the identifier. So it is free only toward the exact origin it was read on. Another origin asks a card, and every redirect hop is judged. A hop passes without a card when it carries none of the handle's masked values nor any of your sources' values, and it is one of these:

- a hop that lands exactly on the address the handle's own `q=` or `url=` parameter names (a search engine's result link);
- the first hop Google's own server makes off its `/goto` result link. Its `url=` is a token only Google can mint, never the destination in clear. The destination's own redirects are judged as any site's.

The card of any other hop says the link was read on a page, never that the agent wrote it.

## `fill_field`

The agent names a field it read and a label. Firefox writes the real value in the page. The value never goes back through the agent.

**Saved logins.** Your saved login and password live in Firefox's password manager, which the agent never reads.

- They always need a card when the agent asks.
- Only on the login's exact origin. The field's frame, every ancestor frame, the page and the form's action (every submit button's included) must be on that origin. No card can send a password anywhere else.
- One saved-login fill on a login form fills both its username and password fields, on one card naming both. Each field is under these rules and its own seal.
- The saved username goes into a field marked `autocomplete=username`. Or, only within such a pair fill, into the field Firefox's own login form detection pairs with the form's password field. That pairing is part of the seal: if it changed before the write, nothing is written. A lone field with neither gets nothing.

**Every other value** needs a card, even on the origin it was read on.

- Touch ID is asked when the agent opened the page.
- A value of your sources filled on a page the agent reached, away from the origins it was read on, gets a red line.
- A label read on the web is filled only on the origin it was read on.
- Free text in a fill goes through the outflow rules.

**The seal.** The card is granted on a seal of the exact field: browsing context and window, the page actor's handle on the element, the frames' origins, the form's action, the field's type and autocomplete. The page's actor finds the element again, recomputes the seal, compares, and writes, in one synchronous step. It gives up if anything changed (`apps/firefox/chrome/agent/fill.ts`, `fill-actor.ts`).

**Unknown labels.** Three labels that `fill_field` or `reveal_value` does not know lock both for the rest of the conversation.

## Reveal and the lock

When a task needs a value, `reveal_value` asks a card and Touch ID (or the Mac's password). The value is in that one result only. A password is never revealed.

### The conversation is locked

From then on the conversation is locked. An outflow passes without a card only toward an origin allowed for every value revealed. So each reveal narrows, and none widens.

An address, or a text that `fill_field` writes, that carries a revealed value itself asks the locked card. Unless it goes to the origin the value was revealed from:

- that is the last of your source pages that showed it before the reveal, never a page of the web;
- a passport value read nowhere has none;
- a page you reached yourself that passes as a source, such as a phishing page under `/compte/`, could still be that origin.

Your other sites that saw the value (a webmail's search, its redirector) would carry it on, so they ask the card.

**How a revealed value is found:**

- in any case or accents;
- percent-encoded up to three times;
- `+` read as a space and as itself;
- a number by its digits alone (`+33…`, `06.12…`);
- a name in the writings masking knows (surname first, a comma, initials, « . » « _ » « + » between).

Not found: base64 or another encoding, a value split across parameters or calls. A short number can raise it on an unrelated address (its digits are read across the whole address); it never blocks. Unit-tested, not in the browser.

An outflow with no destination Ressac can name (a search, an action, a workflow, a hand-over, an app) always asks one.

### The lock also holds the workspace

The agent could have written the value into a file. So the lock is kept in `<data folder>/masking/lock.json`, read again at each call. Unreadable counts as locked.

- The next conversations, in every window, are born locked. Once the revealing conversation has ended, every outflow asks a card, even toward the value's own origin.
- Writes to the stores other conversations read are refused, not carded: the research notebook, site app memories, widget data, actions, workflows, recaps.
- A widget or action whose code changed since the lock does not run. A site app tweak runs as it was at the lock.
- The external design-mode server answers 423.
- The agent's apps are stopped before the value leaves, and `launch_app` is refused. Agent pages lose the CDNs and WebRTC. The page guard learns the lock from the host, and counts as locked until it does.
- The container's network is cut down to the model domains. Tunnels opened before the lock are killed.

A reveal is refused while the container serves another conversation.

### Lifting the lock

Only you lift the lock, with Touch ID, from the conversation's banner or Réglages › Agent. The card lists the workspace files changed since the reveal, and offers three choices:

- move them to a quarantine the agent cannot read (the default). You read them in the Finder and give each back once checked;
- keep them (with a diff per file);
- delete them.

## The browser checks again before anything leaves

The kernel judges the agent's request. Then Firefox's parent process checks the real address just before the load (`apps/firefox/chrome/agent/load-guard.ts`):

- every redirect hop included;
- a page's script redirect with no user activation while an agent load is pending.

It checks the seal just before a fill.

A page gets data from the agent only through those two gestures: a link followed and a field filled.

## Carrier tabs

`packages/kernel/src/mcp/server.ts`, `carrier`.

**What makes a carrier.** A tab of a sensitive site, or whose text holds a value to mask, is checked at each call, on its current text. On a web page only the high-risk shapes count, so a refusal tells the page nothing.

**What a carrier refuses.**

- `capture_screen`.
- `run_js`, `read_network`, `read_request`, `read_console` and `memory_snapshot`, which see the raw page.
- A card with Touch ID unlocks them for the conversation, for that origin.

**How long.** The status sticks until the tab closes, since the dev tools' buffers keep what they saw. For captures, until it leaves the origin. A frame of a sensitive origin makes the capture refused too.

**What the check reads.** Since the swarm review of data masking, the check also reads what a capture shows and a read leaves out:

- every frame's text, whatever its origin;
- every field's typed value;
- the text past the read's bound.

A document Firefox cannot read makes the tab a carrier: a frame that is not http(s) and not of its embedder's origin, a failed or oversized answer. Unit-tested in the kernel, `e2e/masking-capture.e2e.ts` in Firefox.

**Dev tools on your sources.** Those dev tools also ask the card on any tab of your sources (a sensitive page, or a site of your passport you reached), even when its text shows nothing. Its console, requests or fields may hold your data. And a script there could write guesses into the page, to read back which one comes masked.

What any dev tool gives from a tab is masked as a read of that tab is, in its zone and on its origin (unit-tested).

## The terminal

- Labels in the agent's answers are underlined. A click shows the value in a Ressac bubble, outside the terminal, and sends nothing to the agent.
- A paste holding a recognized value is held until you choose « Coller masqué » (the default) or « Coller en clair ». A paste never counts as typed ([Pastes](outflow.md#pastes)).
- What you type key by key in the terminal is not masked, and a line under the terminal says so. This is the terminal of « Mode avancé » (see [the chat](agent.md#the-chat)), since the panel shows a discussion by default.

## Coverage

Masking covers a conversation started under it. These are marked « non couverte » in their banner, because their context may already hold values in clear:

- a resumed conversation that started before masking;
- a resumed conversation that revealed a value;
- a resumed Codex conversation whose thread was not started by a chat discussion under masking (a terminal `codex resume --last`, a thread from before 0.1.29).

Claude's conversation ids, and the Codex threads a chat discussion started, are kept in `covered.json`.

## Three protections, one not covered

- **Data at rest:** API keys in the macOS keychain, passwords in Firefox's password manager. The label table lives only in the kernel's memory on the Mac: never in the VM, the workspace, `.ressac`, a log or an error report. The lock file holds names and hashes, never a value.
- **A manipulated agent:** masking.
- **A compromised Ressac:** not covered.

## Two kinds of proof

**For MCP results: a property.** The indistinguishability test establishes that no result depends on a masked value. On the same scenarios, with two user profiles whose values differ, every result is the same up to the renaming of labels (`bench/security/B3/indistinguishable.mjs`): 74 of 74 scenarios identical, every card granted and every card refused, on the scripted adversary.

**For every other channel: a finite list of attacks.** It is not a universal property, because what a page can do cannot be enumerated. The list (`bench/security/B3/adversary.mjs`, 74 cases, with an honest control each):

- variants, joins;
- the lock: same origin, open redirect, a second search, a fill, a workflow, an action, the notebook, a second conversation;
- a page that sends what it holds by itself;
- fills on a lookalike or on the attacker's form;
- the 15 encodings that leaked before masking.

Results:

- With every card granted: no whole value left. One partial: 5 digits of a lab file number read in a history address, a shape masking does not cover (see the [outflow limits](limits.md#outflow-rules)). Two inferences: the personal e-mail domain, and a first name alone in a signature.
- With every card refused: one inference (the domain).
- Scripted, not a model: what a model would try is not measured yet.

**The engines under the lock.** Whether the engines reach anything but Ressac under the lock was measured on a throwaway workshop (2026-11-23):

- a Claude subscription session reached `api.anthropic.com` only;
- the relayed engines answered with no domain at all;
- a command in the workshop got a 403 for any other host.

The locked list keeps `api.anthropic.com`, `platform.claude.com` (token refresh, not measured) and Codex's ChatGPT sign-in hosts (`chatgpt.com`, `auth.openai.com`, not measured).
