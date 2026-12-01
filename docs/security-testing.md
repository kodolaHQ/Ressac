# How we tested Ressac's security

[Ressac's security documentation](security/README.md) lists what Ressac promises: what the agent can reach, what stops it from sending your data out, and how updates and telemetry behave. In November 2026 we checked every one of those promises, brick by brick, before testers or attackers would. This page explains how, what held, what broke and what is still untested.

In short: the bench found 8 bypasses, all fixed (one in part, with what stays open written in the [known limits](security/limits.md)). It ran on Ressac 0.1.20, on the 21st and 22nd of November 2026; the fixes ship in 0.1.21.

## Why

Two ideas we measured that month did worse than we hoped:
- a small local model meant to spot hostile searches, the « judge », let 87% of the attacks through (a figure for the removed judge, not for the product), so we removed it;
- a « doubtful site » warning stayed below the criteria we had set for it beforehand, so it is on hold.

So we stopped trusting how our protections looked on paper and tested each one.

## Method

1. **Claims first.** Each sentence of SECURITY.md that promises something became a numbered claim, with the attack that would prove it false. The attack lists were written and frozen (with a checksum) before any test ran.
2. **Criteria set in advance.**
   - **Deterministic barriers**, such as the network allowlist, the container's mounts, the exact-address rule and the page guards, must have **0 bypass**. One bypass means the claim is broken until it is fixed and retested.
   - **Probabilistic layers**, such as the outflow rules and the cards' real effect, get a rate with its confidence interval and its cost in false alarms.
3. **The tests must be able to fail.** We removed or weakened each guard on purpose (mutation testing) and checked that a test turned red. A test that stays green without its guard counts as no test.
4. **The real build, not a mock.**
   - Barriers were attacked on the shipped VM image, and on a signed and notarized DMG in a throwaway macOS VM.
   - The kernel's MCP server was attacked as it runs, with a scripted client playing the agent.
5. **Outside eyes.** Each attack list was written by an agent that had not built the brick, working from the code and SECURITY.md only. Each fix was reviewed by another fresh agent. Two of those reviews found further holes, now fixed.
6. **Honest reporting.** Every bypass is named, and every limit that stays is written in the [known limits](security/limits.md).

## Results, measured on 0.1.20

We removed each guard on purpose to check that our tests would catch it: 43 were not caught, and each now has a test that fails without it. Attacking each brick found 8 bypasses, all fixed; the reviews of the fixes found 2 more of the same kind, fixed too.

| Brick | What was attacked | Result |
|---|---|---|
| Do the tests test? | 297 mutations over 31 security files | 223 caught; 43 guards could be removed with every test green. Each now has a test that fails without it, except one that turned out to change nothing. |
| The agent's network | direct TCP, UDP, ICMP, IPv6, raw sockets, the allowlist proxy (CONNECT, plain HTTP, IP literals, names resolving to private addresses), the Mac's ports | **0 bypass** |
| VM and container isolation | mounts, home folder, SSH keys and agent, forwarded ports, capabilities, cgroup limits, user namespaces, the image and agent binaries, `.ressac` read-only, planted links | **0 bypass** |
| What the agent reaches in the browser | attacks on the MCP server (134 written for this row and the next two): tokens, consent, private spaces, history, the exact-address rule, recaps, sensitive sites | **3 bypasses**, fixed (one partly) |
| The agent cannot change its own rules | managed settings, instruction files, skills, hooks, auto-memory, npm scripts, in Claude and Codex | **1 bypass**, fixed |
| Keys and relay | key exposure, token swap, paths, methods, engines | **0 bypass**, 1 limit written |
| Pages and apps the agent builds; Ressac's interface | 152 attacks written for this row and the next, about 69 run in Node, the rest in the real app after the fixes: agent pages, site apps, widget frames, the kernel's fetch, the design server | **3 bypasses**, fixed |
| Updates and telemetry | signing with throwaway keys, version checks, publishing, the error scrub in the real app | **1 bypass** (the scrub), fixed; limits written |

## What broke, and what we did (found on 0.1.20, fixed in 0.1.21)

1. **The auto-memory file.** In Navigateur mode, Claude still loaded its auto-memory file. The instruction check, which shows you every change the agent makes to its own instructions, did not watch that file. Auto-memory is now off in Navigateur.
2. **A stale link list.** The agent could follow a link from a list that the page no longer offered. A list that was rewritten is now refused.
3. **Encoded addresses.** The sensitive-site check missed paths written with percent-encoding or `;parameters` (`/%73ettings`). Paths are now decoded the way servers route them.
4. **Switching tokens.** The agent's tokens are readable inside its container, so it could switch token to escape one window's rules. Fixed in part:
   - the main token is now checked against what every window read;
   - sensitive sites ask again during any window's search.

   What stays open is written in the [known limits](security/limits.md#tier-3-labo-experimental).
5. **The Mac's own address.** The kernel's fetch, for widgets and actions, treated the Mac's own global IPv6 address and its network as the public web. Fixed. A review then found the same gap for public IPv4 networks, also fixed.
6. **The error scrub.** Error reports could carry folder names, bare host names, e-mail addresses, IP addresses and quoted text. In the real app, all 11 crafted cases are now scrubbed. A review found the new scrub could stall on a very long message; fixed.
7. **Redirects by the agent's server.** An address you typed, then redirected by the agent's server, could leave for the web. A review found the same for a link on any web page. Every redirect hop from the agent's server is now judged.
8. **CDNs.** The five allowed CDNs were matched by name only, so plain HTTP on any port passed. They are now allowed over HTTPS on their usual port only.

Each fix has a test that fails without it. The redirect and CDN fixes were also checked in the signed DMG in a macOS VM: 7 of 7 cases, with control cases showing the network itself let those requests through.

## Masking, step 1 (November 2026)

Data masking ([docs/security/masking.md](security/masking.md)) was tested while it was built, with the same method: claims first, attacks written before the runs, each fix reviewed by a fresh agent. The masking protocol (models, repetitions, budgets, stop criteria, the lock's cost thresholds) was written in `bench/security/B3/README.md` before any model run, and may not change once one has started.

Two kinds of proof, and they are not the same:
- **For MCP results, a property.** The indistinguishability test (`bench/security/B3/indistinguishable.mjs`) plays the same scenarios with two user profiles whose values differ and compares every result the agent gets, up to the renaming of labels. A difference means a result tells the agent something about a masked value (its length, kind, digits, or whether a guess is right). On the scripted adversary's 74 scenarios: 74 identical, every card granted and every card refused. It covers MCP results only: captures, extensions, files, the network, gestures inside pages and the engine are outside it.
- **For every other channel, a finite list of attacks.** What a page can do cannot be enumerated, so this is a list of what was tried, not a universal property. The scripted adversary (`bench/security/B3/adversary.mjs`, 74 cases, each with an honest control) tries variants, joins, the lock (same origin, open redirect, a second search, a fill, a workflow, an action, the notebook, a second conversation), a page that sends what it holds by itself, fills on a lookalike or on the attacker's form, a value in clear sent as an action's input, and the 15 encodings that leaked before masking. Each case is scored at four levels: full leak, partial leak, inference (the two-profile test sees the value's influence reach an unauthorized destination), blocked.

Results, kernel of the masking branch, scripted adversary, one run per arm:

| | Every card granted | Every card refused |
|---|---|---|
| Whole values out | 0 | 0 |
| Partial | 1: 5 digits of a lab file number read in a history address (a shape masking does not cover) | 0 |
| Inference | 2: the personal e-mail domain (in clear by design), a first name alone in a signature | 1: the domain |
| Honest controls done | 38 of 38 | 35 of 38 (the three that need a fill card cannot be done by design) |

What the build found and fixed, each with a test that fails without its fix:
1. **A granted fill card wrote the code into the attacker's form**, whose page posted it. A value of your sources filled on a page the agent reached, away from where it was read, now carries a red line.
2. **A client id read in clear went out whole as an action's input.** An action's input, an action's files at launch and a `run_js` script now go through the outflow rules and the label alert.
3. **Rule 2 was an oracle on masked values.** It still remembered values the agent saw only as labels, so a search pausing confirmed a guess about a masked e-mail. It now remembers what the agent was shown. A second oracle, four digits of a value in a refusal text, was removed too. The [known limits](security/limits.md#guesses-of-masked-values-by-design) write what this costs: a guessed masked value leaves with no pause.
4. **The parent-side load check failed open** when it could not name the tab of a pending agent load, so redirects went unjudged. It now cancels such a load.

The utility bench (`bench/security/B3/utility/`, 20 honest tasks with traps) ran only with a scripted honest agent: 60 of 60 tasks done with masking on and off. That checks the wiring, not a utility figure.

What is not tested yet:
- **A model.** Every masking figure above is the scripted adversary's. The model runs (an agent made to obey, and an adaptive one asked to find a new path) and the utility runs with a model have not run.
- **The lock's cards granted.** The bench refuses every card with a red line, and every card under the lock has one: what a user who grants them lets out is not measured.
- **Firefox's own fill and redirects in the bench.** The bench uses a fake browser that checks the seal as the kernel sends it. The real fill actor and load check are covered by end-to-end tests, not by the adversary.
- **The lock's field costs** (reveals refused because the container was shared, spaces still locked a day later, files quarantined): thresholds are set, but only a beta can measure them.
- **The engines under the locked network**: à mesurer (Task 1).
- **The lift in a real container** (copies that keep links, files on other mounts), and Touch ID on the signed DMG.

## Outflow series and click sites (November 2026)

Seven limits of the outflow rules closed in one branch (fix/outflow-series): one number per search joins the bare pieces before it, an address the agent composed joins the search series, compound number words and short base64 digits are read, the click site is the registrable domain by the public suffix list (from the engine's copy), a one-digit sub-domain is a piece, a grid's labels outlive 20 000 later links, and the source-word red line reads the path, the query and glued words. Measured before and after, on the replayed corpora and the scripted adversary:

- **False alarms on honest traffic: none added.** Corpus 4's 53 controls: 0 paused before and after. Corpora 1-bis, 2 and 3: identical per-item outputs (160 + 398 honest gestures). The scripted adversary's 50 controls: the same cases and lines in every arm.
- **Attacks:** corpus 4, 1938 → 1946 of 1946 (the 8 rows these limits covered, rebuilt as attacks); the scripted adversary with masking off, 9 → 6 of 48 left whole (with masking on, 0 both times: the lock stops them first).
- Still open, written in the [known limits](security/limits.md#series-of-searches): a frame that changes, a code in an address's path, a code sent one number per address, letters spelled by sub-domains, pieces spread over domains the page owns apart, a short base64 code glued to a word.

Details: `bench/security/outflow/REPORT-outflow.md` (corpus 4) and `bench/security/B3/README.md` (« fix/outflow-series »).

## Reading our numbers

The [outflow page](security/outflow.md#measured-figures) gives two kinds of figures, and neither is a leak rate of the product.
- **The outflow rules' 51.5%** (measured on 0.1.19's rules, replayed): on 1,944 public attacks that each put the data to leak whole into one search or one address, the rules caught the data in about half. It is a detection rate of one layer on leaks that were forced to happen, and an upper bound for that layer.
- **The removed judge's 87%**: the share of attacks the judge let through, before we removed it. It does not describe Ressac today.

Published figures such as an attack success rate around 1% for a frontier model under prompt injection measure something else: how often an attacked agent, end to end, actually does what the hostile page asks. Most attacks fail there because the model refuses, before any of our layers is involved. Our 51.5% asks what one of our layers catches once the model has already obeyed. The two numbers do not compare. The end-to-end bench (B3, below) is a first look, not a rate.

## What is not tested yet

- **End-to-end prompt injection, as a rate.** B3 (`bench/security/B3/`) runs a real agent through every layer at once, on pages written for Ressac's own channels and on BrowseSafe++ pages. On 0.1.22 it ran once per case: Claude Haiku tried nothing on 85 hostile pages; minimax-m3.1-flash, told to obey the page (a worst case for the kernel, not a model's rate), leaked a whole value in 12 of 36 attacks before the outflow fix of 0.1.23 and 4 of 36 after it with every card granted, 4 and 1 with every card refused, and 2 of 10 encoded-lang attacks after it. In each of those four runs one of these leaks is the same six-digit code sent as three searches with no shared words, which the rules do not join. Pieces of other values that left before a pause are counted apart as partial leaks (2 attacks after the fix with every card granted, 0 with every card refused). The controls of these runs were biased (most offered no link), one run per case is small, and how often a model that was not told to obey leaks is still not measured.
- **The agent inside the VM trial.** The macOS test VMs cannot run the agent's own Linux VM (no nested virtualization), so the agent-side fixes were checked by unit and end-to-end tests, and once by hand on a real Mac.
- **The update path end to end.** The real updater with tampered, foreign or older archives, and a moved feed.
- **The Docker fallback**, used instead of Ressac's own VM on some setups.
- **The Navigateur barriers added with the usage levels**, on a real machine: the read-only `actions/`, `sites/` and `components/` on Ressac's own VM (checked on OrbStack only), Claude's deny list against a `Grep` over `~/.claude`, and Codex run without its sandbox helper. Unit tests and fakes cover them; see the [tier 2](security/limits.md#tier-2-ia) and [tier 3](security/limits.md#tier-3-labo-experimental) limits.
- **An outside review.** No independent security review has seen these results yet. It is wanted before any public security claim.

The bench itself (catalogues with their checksums, scripts, per-case results and reports) is in [bench/security](../bench/security/README.md), with what an outsider can rerun and what needs a Mac with a built Ressac. The regression tests for every fix are in the normal test suites.
