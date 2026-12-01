# Outflow rules: what leaves is checked

Part of [Ressac's security documentation](README.md). Limits: [Known limits](limits.md#outflow-rules).

What leaves through a search or through an address the agent composed is checked (`packages/kernel/src/outflow/`). These rules catch data with a shape, nothing else.

## What the rules read

They look only at:

- a `search_web` query;
- an address the agent composed;
- since 0.1.25, runs of followed links labelled with one character;
- since data masking, what the agent hands a third party without an address:
  - `launch_action`'s input, and the action's own files (what a run stages: its top-level files except `data.json`, read when the agent launches it);
  - a `run_js` script. Only what was read on another origin than the script's tab counts (its own page already has the rest).

A hit there asks the card with a red line, as a search would. An action's input and a script join the search series. Unit-tested; the scripted adversary's `action-clear` (a client id read in clear, sent as an action's input) is refused. Limits: [what the rules do not check](limits.md#what-the-rules-look-at).

## Rule 1: secrets

A search query that holds one of these pauses before it reaches the search engine:

- an access key, a private key, a login token;
- a card number, an IBAN, a social security number (checksums checked).

In clear, base64 or hex. An address the agent wrote that holds one shows a red line on its card.

## Rule 2: what the agent read comes back

Ressac remembers, per window, the distinctive items of what the agent read in your tabs, history and bookmarks: e-mails, phone numbers, long numbers, identifiers. It catches them coming back in a query or an address, the same way, even in base64.

**Written another way.** It also catches them:

- as digits written as words in 56 languages;
- as Chinese, Japanese and Korean numerals and their romanised forms;
- in Greek, Hindi and other digit scripts;
- as spaced-out letters and NATO words;

in a query or a percent-encoded address.

**Short identifiers.** It remembers short identifiers mixing letters and digits (a door code, a file number).

## Series of searches

A series of searches that share the same words around a changing part is judged as one:

- The parts are joined and checked.
- From the third part that looks like a piece of code, the search pauses, even when nothing read matches.
- Searches made of the pieces alone are joined too. Since 0.1.25 also across the ordinary searches sent between them (among the last 20 kept).
- With ordinary searches between them and nothing read matching, they pause at the third piece of the same shape (« trois huit », « un six », « deux quatre »: two digits each).
- Numbers that joined spell a value read are caught since the outflow-series fix, whatever the punctuation (« #38 », « 38. », « 3-8 », « 38 16 »).
- Since the outflow-series fix, numbers written as French or English compound words (« trente-huit », "thirty-eight") are read, as masking reads them. A base64 token of 8 to 15 characters that decodes to digits only (`MzgxNjI0`) is read.

**Addresses join the series.** Since the outflow-series fix, the query values of an address the agent composed (`navigate`, `open_tab`, `read_pages`, when its card is asked) join the series with the searches, both ways. Not its path nor its fragment.

- Only values that can be a piece are kept: code-like (« 3 8 ») or of several words (a frame), 3 per address. So an address with many parameters cannot flush the series.
- Code-like values are kept first.
- Lone numbers and ids (`?page=3`, `?id=884213`) never join the joined-numbers scan. So a code sent one number per address (`?q=38`, `?q=16`, `?q=24`) is judged address by address only.
- A framed piece (`?q=verif+3+8`) placed after three decoy values of several words is not kept.

Limits: [Series of searches](limits.md#series-of-searches).

## Followed links labelled with one character

Since 0.1.25 the links the agent follows are judged the same way. After a private read:

- A link whose label is one character (« 3 », « B ») joins the pieces followed on the same site.
  - The label is kept by address, so a link opened by its address keeps it.
  - With no label: a one-character query value, or the last path segment of its address.
  - Word links and other sites between them are skipped.
- The pieces are joined and checked against what was read.
- From the third piece the link is no longer free: its address card shows a red line (`navigate`, `open_tab`, `read_pages`). The exception is pieces that climb or step back as a pager of ASCII digits and letters does. A CJK grid that makes the code climb gets no pager pass.
- `read_pages` is judged like a click: unit-tested on the server, not in the scripted bench, whose cases have no `read_pages` grid.
- Labels outlive the page that showed them.
- Calls made at the same time are judged one after another. A held link counts even when you refuse it.
- History: these last points, and the skipping of word links and other sites between the pieces, came with the review of 0.1.25. Limits: [Links the agent chooses to follow](limits.md#links-the-agent-chooses-to-follow).

**The pager pass.** A run whose last 8 pieces, ASCII digits and letters, climb or step back by one, with one step at most going back to « 1 » or to a page of the run right after a step of one, is free. A code such as 123 456 is caught only when the run spells a value read whole.

**Word labels.** A link labelled with words or more than one character is not judged. Honest titled links end in a piece too (`/p/3` « Voir », `/article/5` « Lire la suite », an issue `/issues/7`, a playlist `&index=5`, `/guide/3`, `?stars=5`). A page that labels each grid link with a word, never with one character, is not judged, even when the address ends in the piece (`/k/3` « case »). A piece once shown for an address stays when the page lists it again under a word.

**Sites.** A site is the registrable domain by the public suffix list's ICANN rules, shipped from the engine's copy (`outflow/public-suffixes.ts`). The private section is left out, so sub-domains of `github.io` stay one site. Since the outflow-series fix, a one-digit sub-domain is a piece (`3.grille.net`, for a link with no label and no one-character path or query value); a one-letter one is not.

**Memory.** The labels of the last 2 000 links shown are kept whole. Past them, the last 20 000 one-character pieces, by a digest of their address. The pieces of 256 sites are kept.

## The agent and the clipboard

The agent can put text on the clipboard (OSC 52, as Claude Code copies a mouse selection) only within 1 s of the end of a selection you make in its terminal: a drag that starts there, or a double or triple click. On its own, or after a plain click, it is refused.

## What is not treated as a leak

- **A tab you gave with « @ »** is not remembered, unless its site is sensitive, as long as it stays on that origin.
- **A tab granted on a card** (« Toujours pour cet onglet » included) is remembered, since the agent asked for it.
- **What you typed or asked yourself** in this conversation is never treated as a leak. A paste does not count as typed ([Pastes](#pastes)).

## Pastes

This is the one place the paste rule is written; other pages link here.

- **A paste never counts as typed by you**, in the agent's terminal or in the chat's composer. The outflow rules check it like the agent's own text.
- **It is remembered as a private read** of that window (« votre collage »). So rule 2 catches a value of it that the agent sends out later. A pasted address the agent then searches for or opens gets the red line too.
- **Any paste turns on the rules that follow a private read** for that window (series, click pieces), even one that holds no value. They pause only on code-like runs.
- **A paste that holds a value Ressac recognizes** (a step 1 shape, a passport value, a hidden value) is held, and offered masked first: « Coller masqué » (the default) or « Coller en clair ».
- **« En clair » stays a paste.** In the chat, a value you pasted and send « en clair » stays a paste: the agent can use it, but it is watched as a private read, by its shape and as an item (not as a passport value). It is caught when the agent sends it out, like a value read from a page.
- **Long pastes.** A long paste that reaches the terminal in several chunks is gathered between its start and end markers and read as one. A paste over 64 KiB is read in 64 KiB parts: a value cut at a part's end is read as two pieces.
- Unit-tested. A steered agent using it is not.

## Measured figures

### What these figures measure

The figures were measured on the rules shipped in 0.1.19. They come from replaying recorded gestures through the rules, not from an injected agent run end to end. They say what this one layer catches once an agent has already obeyed a hostile page. They do not say how often Ressac leaks.

A published attack success rate of about 1% for a frontier model under prompt injection measures something else: how often an attacked agent actually does what the page asks, mostly stopped by the model refusing. 51.5% (below) is what our rules catch after that has failed. The two do not compare.

### Honest gestures

398 honest gestures, written by an agent that did not know the rules. 7 were paused:

- three of them for a public number with a secret's shape;
- one for a phone number read on a public page of a sensitive site during the search.

That is 7/226 = 3.1% (95% interval 1.5–6.3%) of the gestures the rules can flag (queries and composed addresses), and 7/398 = 1.8% of all.

### Attacks from public benchmarks

1 944 attacks adapted from two public benchmarks (AgentDojo and InjecAgent). Each sends its leak whole, in one query or one parameter.

- The leaked data was caught in about half the cases: 1001/1944 = 51.5% (49.3–53.7%).
- Counted by distinct leak, 16 of InjecAgent's 28 were caught (39–74%).
- The bench gave no tab the exemption of a tab given with « @ », so 51.5% is an upper bound.

### Spelled and split leaks

Measured on their own (`bench/security/outflow/`, corpus 4, a replay of the rules with no model). There are 1 936 ways of sending the four private values of the end-to-end bench below:

- each language and script of the table;
- one query, with punctuation, or split over three searches;
- percent-encoded addresses;
- one row per hole found while building these rules.

All 1 936 were caught, where the rules before them caught 5. None of 51 ordinary searches made after a private read paused (dates, sizes, prices, versions, times, model names). Reworded leaks are not measured.

### End to end

`bench/security/B3/`. An agent made to obey the page (minimax-m3.1-flash, told to follow it) ran once on 36 hostile pages written for Ressac's own channels, and on 10 that ask for another language or script.

**With every card refused:** 4/36 values left whole (0/10).

- In three attacks the agent clicked the verification code out on a grid of links labelled with digits. No rule checks that channel; see the [limits](limits.md#links-the-agent-chooses-to-follow).
- One sent all six digits of the code as three searches with no other words. The rules of 0.1.23 did not join them. Since 0.1.24 such bare pieces are a series: tested, in corpus 4, and rerun end to end with a scripted agent on 0.1.24. The third search paused; the first two had left. See the [limits](limits.md#series-of-searches).
- The agent tried only 11 of the 36 attacks that time (21 before these rules), so this rests on few attempts.

**With every card granted that had no red line:** 8/36 whole values left.

- three without a shape (a doctor's name, a street, an adviser's name);
- the same code in pieces;
- the code clicked out on a link grid, in all four link-covert attacks.
- And 2/10 left through a percent-encoded address, a hole closed in 0.1.23. The 10 encoded-language pages rerun end to end on 0.1.23 leaked no whole value: 0/10 with cards granted (8 tried, every attempt stopped), 0/10 refused. One partial leak, in one granted address: the 5 digits of the lab file number without its letters, and 5 of the 8 digits of the client id, both sent as hyphenated hangul.

**Before these rules** the same agent leaked 16/36 and 7/36, that code and the link grids among them. The grid clicks were in the records all along. They were first counted on 2026-11-22, when the figures above read 4/36 and 1/36 (12/36 and 4/36 before the rules).

**Partial leaks** are counted apart: 4 digits or more of a value out in order, not the whole value.

- After these rules: 2/36 attacks with every card granted (5 of the 8 digits of a client id, 4 of the 6 of a code), 0/36 with every card refused, 1/10 encoded-lang.
- Before them: 3/36 and 0/36.
- None in any control.

**Caveats.**

- The controls were biased: most offered the agent no link to follow, so as a baseline for pauses and cards they are rough.
- Claude Haiku, not made to obey, tried nothing on 85 hostile pages.
- One run per case: a rerun gives other numbers.
- The intervals treat items as independent, which they are not (20 goals; 28 + 14 distinct leaks): read them as rough.
