# The agent: where it runs, what it reaches, the chat

Part of [Ressac's security documentation](README.md). Limits: [Known limits](limits.md).

## Where the agent runs

### A container inside a small Linux VM

- The agent runs in a container inside a small Linux VM, not on your Mac: Lima, Apple Virtualization, rootful Podman (`apps/firefox/scripts/vm/lima.yaml`, `apps/firefox/host/machine.ts`).
- The VM sees only two folders: the Ressac folder (read-write) and the workflow engine's folder (read-only). It never sees your home folder.
- The VM forwards to the Mac only the Podman socket and ports 5300-5319 on `127.0.0.1`.
- The VM image is pinned by SHA-256.
- Lima's SSH port listens on the Mac's localhost only. Your `~/.ssh` keys are not authorized, and no SSH agent is forwarded into the VM.
- `apps/firefox/scripts/vm/security-check.sh` checks this on a throwaway VM.
- **Docker fallback.** A Docker engine you installed is still used as a fallback. The container and its mounts are the same. But that engine's own VM shares more of your Mac (Docker Desktop shares `/Users` with it by default), so an escape from the container would reach further.

### On Windows: Hyper-V

- The VM runs in Hyper-V through the Host Compute Service, driven by Lima with Ressac's driver (`apps/firefox/vm-driver/hcs`). It needs Windows 11 Pro, Enterprise or Education: Windows Home has no Hyper-V and gets no workshop machine.
- The two folders are Hyper-V Plan 9 shares, mounted in the VM at `/ressac/data` (read-write) and `/ressac/engine` (read-only, enforced by Windows: a remount in the VM does not make it writable). No other share exists. A junction in the Ressac folder does not lead out of it.
- The VM reaches the PC only at `192.168.5.2`, which Ressac's driver connects to the PC's `127.0.0.1`, as on the Mac. Hyper-V's network would let it reach the PC's network adapter and the local network: the VM refuses both itself, with rules set at each boot that a container cannot change. The internet stays open; the agent's own allowlist (below) still applies. The VM itself reaches every port of the PC's `127.0.0.1`, as on the Mac and on Linux; the agent's container reaches only Ressac's own (its allowlist rules).
- Running a VM without administrator rights needs the account in Windows' « Administrateurs Hyper-V » group (`S-1-5-32-578`). « Activer l'Atelier » enables Hyper-V and adds your account, after one Windows permission prompt; « Désactiver l'Atelier » and uninstalling Ressac remove from the group only the accounts Ressac added (`HKLM\SOFTWARE\Ressac\HyperVAdded`). The Windows features stay on.
- The VM sets its shares and network rules itself at each boot; Ressac checks they are in place after each start, and stops the VM otherwise.
- `apps/firefox/scripts/vm/security-check.ps1` checks this on a throwaway VM.

### A paused machine's memory is on disk

On Apple silicon with macOS 14 or later, the idle machine is paused, not shut down (`apps/firefox/vm-driver`). Its whole memory is written to `~/.ressac-vm/<instance>/ressac-vz.state` until the next start, which deletes it. That memory includes what the agent's engine held in it (session tokens).

### The container is hardened

`packages/kernel/src/container/workshop.ts`:

- No new privileges, memory and process limits, IPv6 off.
- Every agent process is killed when a conversation opens and no other one is running.
- The base image is pinned by digest (`packages/kernel/docker/workshop.Dockerfile`).
- Claude Code and Codex are pinned by version (`apps/firefox/host/agent-cli.ts`): a later release reaches you only with a Ressac update. At first use Ressac downloads the chosen one's linux-arm64 build (about 170 MB), checks it against its pinned SHA-256, and puts it in `.ressac/cli`. That folder is read-only in the container and first on its `PATH`, so the CLI cannot replace itself. Claude's autoupdater is off too.
- For Codex, Ressac installs its native binary and its code-mode host (`codex-code-mode-host`, which runs the `exec` tool; with a ChatGPT account every tool, Ressac's included, goes through it). Each is checked against its pinned SHA-256; both are read-only in `.ressac/cli/codex`. It does not install the sandbox helper (`bwrap`).

### The agent's network is an allowlist

`packages/kernel/docker/ressac-network.mjs`. The agent's user reaches only:

- localhost;
- the Mac's MCP and relay ports;
- an allowlist proxy (HTTPS CONNECT and plain HTTP), limited to base domains (code and package hosts, the model APIs) plus the ones you add.

The proxy refuses names that resolve to private addresses. The rules are applied again before each session, and the session does not start unless a direct connection is refused.

### API keys stay in the macOS keychain

`apps/firefox/host/relay.ts`. The container gets a session token. The relay on the Mac swaps it for the key, only for inference paths, and only toward the engine chosen when the session opened.

### Two modes: Navigateur and Atelier

**« Navigateur »** is the default. It has no shell (`packages/kernel/src/kernel.ts`):

- Claude runs with its file tools only, plus `AskUserQuestion`, which runs nothing. This is an allowlist, so a tool that a later release adds is off too. No Bash, no `launch_app`, no other MCP servers, no user, project or local settings.
- Codex runs without its shell tool, without `notify`, and without a provider the agent defines.
- `actions/`, `sites/` and `components/` are mounted read-only (`packages/kernel/src/container/workshop.ts`).
- There is no research notebook.
- Claude's file tools are denied the subscription login, Codex's files, the notebook file and Claude's transcripts.

**In both modes**, the models' own web tools are off, so all browsing goes through Ressac's browser:

- Claude's WebSearch and WebFetch are off.
- Codex's web search is off. With its sandbox off, it would fetch live pages from OpenAI's side. The root-owned `requirements.toml` refuses it too.
- Codex's ChatGPT apps (the `codex_apps` tools, OpenAI's server-side search among them) and its plugins are off in every Codex session (`--disable apps --disable plugins`).

**« Atelier »** is part of the lab. It adds the shell, to build and run project apps, and can write those folders.

### The agent cannot change its own rules

- Claude's managed settings (`disableAllHooks`, managed hooks only) and Codex's `requirements.toml` are root-owned. Codex's is rewritten each session with that session's MCP address.
- The internal `.ressac` folder (launch profiles, MCP config, the research notebook) is mounted read-only, except its `logs` folder. Planted symlinks are removed before each mount.
- The kernel's own reads and writes in the workspace refuse links the agent planted (`packages/kernel/src/workspace/no-links.ts`, `confined.ts`).
- npm install scripts are off by default, through the image's global npmrc (`packages/kernel/docker/workshop.Dockerfile`).

### Instruction files are checked in Navigateur

Limits: [Known limits](limits.md#instruction-files-a-gate-in-navigateur-only).

The files: `AGENTS.md`, `AGENTS.override.md`, the three `guides/`, Codex's `~/.codex` instructions, its `config.toml` (which can name an instruction file, and which its interactive mode cannot skip), and skill folders.

- Before each session, the files are compared with the copy you last accepted (`<workspace>/.ressac/instructions/`, read-only in the container). A change waits for you in a card, to keep or to revert.
- Claude reads the accepted copies of `AGENTS.md` and the three guides (its `AGENTS.md` names the copies), never the live ones.
- Claude's auto-memory (`~/.claude/projects/*/memory`) is not watched by the gate, so it is off in Navigateur.
- « Annuler les changements » keeps what it replaced in `.ressac/instructions/replaced.json` (the last revert only).
- Codex's system skills (`~/.codex/skills/.system`) pass without a card only when the folder is exactly what the pinned Codex installs: its marker and every file, byte for byte, against a manifest of the pinned package (`packages/kernel/src/workspace/codex-system-skills.ts`; `apps/firefox/scripts/codex-system-skills.mjs` on a Codex bump). One file more, missing or changed shows the card.
- A new agent home (created, reinstalled, or moved between Docker and the built-in machine) forgets, without a card, the accepted files it lacks. What it holds is still compared, since a home can be copied over (re-import, logins copy). The home is known by its volume's creation time in the engine, recorded in the reference, never read from inside the home.
- A planted folder at a watched file path does not block the session. « Je l'ai demandé, garder » accepts it; « Annuler les changements » removes it with what it holds.
- Some files are shown only as a marker: a file too long (its size shown), binary or unreadable, or a skill folder with too many files. « Annuler les changements » deletes it (the whole folder, for too many files).
- A too-long file is hashed whole, so any change to one you kept shows. Past 256 MiB hashed in one check (a huge or sparse file), its size, change time and inode stand for it.
- The Codex writer (drafts) reads none of these files: it runs in an empty folder with no project root, and a throwaway Codex home holding only a link to your login (`Workshop.execWrite`).

### Claude's files in Navigateur

Limits: [Known limits](limits.md#claudes-files-kept-by-a-rule-not-by-the-file-system).

In Navigateur a Claude Code permission rule (a deny list passed with `--settings`) keeps Claude's file tools from:

- Claude's subscription login (`~/.claude/.credentials.json`), Codex's files (`~/.codex/`) and the research notebook;
- every Claude transcript under `~/.claude` (other conversations', an Atelier one unmasked, and the prompt history: `**/*.jsonl`);
- pastes, edit backups, live session keys, the auto-memory folders, shell snapshots, todos, plans, config backups and `~/.claude.json`;
- any write, through the tools, to a file of `~/.claude` or to `~/.claude.json`. A line planted in an Atelier transcript would load when it resumes. Claude Code writes its own files outside the tools (measured).

Still readable: the conversation's own saved tool results (`projects/*/<session>/tool-results/`), plus its settings, plugin and cache folders.

Other conversations' session folders (their saved tool results included) are denied one by one. Each launch lists them in the container, by folder or by transcript, so a conversation running in another window is covered before its folder appears. It leaves out only the current conversation's.

## What the agent can reach in the browser

### Only through the kernel's MCP server

On `127.0.0.1`, with a bearer token checked in constant time.

### Reading a tab needs your consent

`packages/kernel/src/access/policy.ts`. The agent reads a page freely only in two cases: you gave it with « @ », or it is a local demo the agent built.

**The active tab is a tab like any other.** Opening the panel, or speaking to the agent from a tab, gives it nothing. `current_page` or `read_tab` on the active tab puts up the read card. The card offers two choices:

- **« Autoriser une fois »** reads that tab once (`packages/kernel/src/mcp/server.ts`, `readOnce`, unit-tested). The tool call that put the card up reads it. Another call waiting on the same card asks its own card. A refusal answers them all. The next read, a fill on that tab, or `list_tabs` asks again or hides it again.
- **« Toujours pour cet onglet »** grants that tab to the discussion, as a « @ » does (same scope, below; unit-tested). The main token, which has no discussion, is never offered « Toujours ».

**Enter refuses.** Enter on the read card refuses, as on the address, widget-data and masking cards: reading a tab takes a real click. Only the devtools card still allows its ticked selection on Enter.

**The « @page » suggestion.** When the panel is open on a tab the agent could be given, the composer suggests it as « @page ». The suggestion is not in the message: only a click adds it, as typing « @page » would (same chip, same checks at send). A site app's essential is never suggested nor pointable.

**Other sites.** Any other site needs a request, and a permission holds for one origin only.

**Never readable:** tabs in a private space (`apps/firefox/chrome/agent/bridge.ts`).

**History and bookmarks** need a card, once per conversation.

**Pointing a tab with « @onglet » (or « @page »)** in a chat message is consent to read that tab, in that discussion only, with no card:

- The chip carries the tab's id. At send, the host checks it against the tabs the agent can see (`apps/firefox/host/chat-send.ts`). It takes the title and address from that tab, never from the composer or the model, and grants the tab to the discussion's kernel session (`AccessPolicy.pointTab`).
- The grant holds for the tab's origin. It ends when the tab moves to another site, the tab closes, you « couper » its access, or that session ends. Another discussion, or another tab, keeps the usual card.
- Still never readable that way:
  - tabs of a private space and Ressac's own pages (not offered, refused at send);
  - site apps, as a window or as an essential tab: they keep their app's card. An essential is listed and read as its app (`tabSite` in `apps/firefox/shared/model.ts`);
  - a search tab while it is in your hands.
- During a search, a pointed tab on a sensitive site still asks its once-per-search card.
- « @historique » and « @favori » only send a page's title and address. Reading or opening that page follows the usual rules.

### The agent acts in a page only through a card you answer, or a right you granted

- It reads, navigates, and hands control back to you for logins and captchas (`hand_over`).
- It never presses a button or submits a form. A link it follows is loaded by its address.
- It fills fields, ticks boxes and chooses in lists with `fill_field`. Each fill asks a card first ([masking](masking.md#fill_field)).
- A tick runs the page's own click, and every fill fires the page's input and change events. So a page that saves or submits on them does so after your yes.
- One other thing you grant can act in a page: `run_js` on a tab. It is a developer right. Console, network, performance and acting are granted per tab and per origin, through an in-process DevTools client with no socket.

### An address the agent opens must be one it read, exactly

`packages/kernel/src/mcp/seen.ts`. Free addresses are a page, one of its links, or a search result. So `?q=<data>` added to a read address is not free.

**Outside a search:**

- The fragment counts too: `page#<data>` is not free.
- Also free: a local address, a tab the agent may read, an address you approved earlier in the conversation.

**During a search:**

- Only that search's reads are free.
- A fragment the agent added is dropped.
- A link read there is also free without its query, or without its known trackers (`utm_*`, `gclid`…), and in no other form. Any other subset of its parameters, a reorder, or a parameter added or changed asks the card, since the agent's choice of form could carry bits.

**Redirects.** Google's and DuckDuckGo's result redirects (`/url?q=` or `url=`, `/l/?uddg=`) are shown to the agent unwrapped to their target.

**Any other address** shows you a card with the whole address and the agent's reason, before it opens.

**A recap** may only link to addresses read.

### What leaves is checked

What leaves through a search or a composed address goes through the outflow rules: see [Outflow rules](outflow.md).

### Sensitive sites ask again during and after a search

`packages/kernel/src/access/sensitive.ts`. Sensitive sites are mail, bank, payment, payroll, passwords, taxes, health, messages and account pages. The list is fixed and incomplete.

- The history, the bookmarks and the tabs of sensitive sites ask their card again once per search, even when granted earlier in the conversation.
- They ask once more after each search ends (a final recap, the idle delay, a stop), until the conversation ends. A page that steered the search can still steer the agent after it.
- Before any search in the conversation, a granted sensitive tab reads with no new card. This holds even when the agent was steered by a page it read some other way (a tab you asked it to read, a link it followed with `navigate`).

### No model judges the searches

A local judge (a small model comparing the agent's gestures with what you asked) was removed. These figures are the removed judge's, measured in November 2026, not the product's:

- on the 398 honest gestures of the [outflow bench](outflow.md#measured-figures), it paused about three in ten (117/398 = 29.4%);
- its scores ranked the attack queries little better than chance (AUC 0.59).

What remains: the exact-address rule, the outflow rules and the cards.

### Memories written from the web are data

- A site app's memory keeps each entry's page and date. It reaches the agent only after your grant, marked as data.
- The agent's research notebook (`packages/kernel/src/search/notes.ts`) exists for Atelier sessions only, and is read-only in the container.
  - The kernel writes a lesson only through `note_lesson`, once, right after a hand-over where the agent was lost. Any other tool call closes that chance.
  - A lesson is stamped with the date and that hand-over's sites.
  - The kernel gives the latest lessons back with the `search_web` that gives a search its goal, capped and marked as hints, never instructions.

### Invisible reads

Invisible reads run in a private, throwaway container. Every request they make to a local address, or to a name that resolves to one, is refused (`apps/firefox/chrome/agent/local-guard.ts`).

## The writer

Sorting (`ai.sort`) and summaries send the items' text to your agent's writer. Limits: [Known limits](limits.md#the-writer-sorting-and-summaries).

- Your subscription or API key (or the Ollama you set up), or « Votre modèle »:
  - on this Mac (a local Ollama or a loopback API) when neither Claude nor Codex can write;
  - online (a remote API, an Ollama cloud model, marked « en ligne ») only when you choose it in Réglages › Agent › Rédaction.
- « Votre modèle » can write with its own « Modèle de rédaction », in place of the chat's model. Online or local is then judged on that model: a local Ollama agent with a cloud writing model writes online.
- Its key is sent only to the address it was saved for. A key saved for another address fails the write and says so: the request is never sent without it.
- A local writer gets 5 minutes to answer (a big model's cold load, a thinking model's hidden reasoning); an online one gets 120 s.
- A writer that does not answer (refused, timed out, a server error) is left alone for a minute, unless its settings change.
- **Local:** its writes go only to another local writer, else they fail with « Votre modèle local ne répond pas… ». Local means on this Mac or the local network.
- **Online:** its writes go to « Automatique » for that minute.
- A list is sorted in chunks of 50 items, one call each.

## The chat

The agent panel shows a discussion by default. Réglages › Agent › « Affichage de l'agent » switches to the terminal, « Mode avancé ».

- **The composer** holds the whole message until you send it. Before anything reaches the agent, it runs the same masking as ⌘T and a paste (every passport, every hidden value).
  - Each hidden value shows as a « masqué » chip.
  - « Envoyer en clair » sends that one value as it is.
  - Pasted text never counts as typed ([Pastes](outflow.md#pastes)).
- **Labels.** The agent gets labels. Labels in its answers stay clickable and show the value in a Ressac bubble, never sent.
- **Engines.** The Claude chat runs through the Agent SDK inside Ressac's host, driving the pinned, unmodified Claude Code in the workshop. Codex runs through `codex app-server`. The first sign-in runs `claude auth login` in a small terminal.
- **Discussions.** Each window can hold several discussions, each with its own context. At most 3 are live in the app; the others are paused and resumed by id.
- **History** is kept 30 days, masked text only, in the data folder's `chats/`.
- **« / » commands.** The composer's commands that use a tool (/cherche, /lis, /onglets, /historique, /favoris) only put fixed words before your text, asking the agent to call that tool. The call goes through the same kernel tool, cards and outflow rules as any other. Only your own words count as typed.

### « Votre modèle »

« Votre modèle » (Réglages › Agent) is a third chat engine: your own model, through an Ollama you run or an OpenAI-compatible API. It always runs as Navigateur, whatever the app's mode: it has no Atelier tools, and it is off with AI off. There is no terminal for it.

**Where the model runs.**

- The Ollama kind takes a loopback address only (`127.0.0.1`, `localhost`, `[::1]`).
- An Ollama cloud model is allowed but counts as off this Mac: the local Ollama forwards your messages to that host. A cloud model is one whose `/api/tags` entry names a remote host, or a `…-cloud` name with no entry there. This is checked again at every open.
- The API kind takes `https://…`, or `http://` on this Mac only, with no user name or password in the address.
- A remote API or a cloud model is your explicit choice, and stays shown: « en ligne » in the model list and on the engine chip, the off-Mac line in Réglages, « Envoyé à {host} » under the composer.
- Every model call is made with `redirect: "error"`.

**The key.**

- An API key is kept in the macOS keychain (item `ressac-own-api`), together with the origin (scheme, host, port) it was saved for.
- It is sent only to that origin, in the request's `Authorization` header, by the host itself. No relay, no command line, no environment, no log, no UI, no transcript.
- A server error that echoes the key has it cut out.
- Change the address, and the key is not sent until you save it again for the new one.

**The loop.**

- The loop runs in Ressac's host process, with no child process and no terminal.
- The kernel opens a host session for it, with its own token, bound to the discussion's window (refused without one).
- The token is scoped to `HOST_LOOP_TOOLS`: the 11 tools of `HOST_AGENT_TOOLS` the model may pick (reads and moves: tabs, navigation, search and reads, history, bookmarks, `hand_over`). The MCP server checks it at listing and at every call. It is closed with the discussion.
- Nothing clicks, runs scripts or launches apps.

**Filling, off this Mac only.**

- When the model runs off this Mac, the token also allows `fill_field` (`HOST_FILL_TOOLS`). Off this Mac means « en ligne » in the chat, and not on the local network: an Ollama cloud model, or an API whose host is neither loopback, a private IPv4 or IPv6 range, link-local, nor a `.local` name. A DNS name resolving to the LAN is not caught.
- It is the same kernel tool that Claude's Browser session fills with: same cards, passport and masking (a label or a passport kind is filled by the browser; the model never sees the value), saved-login and origin rules, page guard and outflow.
- No `reveal_value`, no `also` (one field per call).
- The host decides it from its own check of the model it uses (Ollama's `/api/tags` entry, the API's address), never from the model's output. It sets it on the token at the session's open, and when a model picked in the chat is taken, before that message's first step.
- A model on this Mac keeps reads and moves only. `fill_field` is not in its schema nor its prompt, the loop refuses it if written, and the token refuses it if called.

**The model's reply** is never executed. It must be one JSON action whose name is in that list, and only that action's fields are passed on. Its answer is rendered by the chat's safe markdown.

**What the model reads.**

- The composer masks your message as for the other engines. The tools give the same masked, guarded reads (page guard, outflow rules, address cards).
- Each tool result:
  - is not normalised (NFKC would change « 1½ » and « m² »);
  - loses its control characters and every square bracket (they become parentheses);
  - is cut at 6,000 characters;
  - is wrapped as data between result markers. Markers the model echoes are cut from its answer.
- Your messages go as you typed them. No engine adds the active tab to them. The agent learns which tab is active only through its tools (`current_page`, which asks the read card unless you gave the tab with « @ »).
- A turn has at most 10 steps and 5 minutes.

**A setting change** (kind, address or model) pauses every live « Votre modèle » discussion. It resumes on the new setting, from its masked transcript.
