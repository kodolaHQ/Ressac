# Pages and apps the agent builds

Part of [Ressac's security documentation](README.md). Limits: [Known limits](limits.md) (widget fetches in [tier 2](limits.md#outflow-rules), the rest in [tier 3](limits.md#tier-3-labo-experimental)).

## Agent pages

Agent pages are served on ports 5300-5319 (`apps/firefox/chrome/agent/page-guard.ts`).

- They may only reach the agent's own local ports, or GET from five known CDN hosts (Google Fonts, cdnjs, jsDelivr, unpkg) over HTTPS on their usual port.
- A top-level navigation needs your gesture.
- An address you type that the agent's server redirects is judged like the page's own navigation.
- DNS prefetch, preconnect and speculative connections are off.
- Agent apps get their own container, and stay on their local origin.

## Site apps

- Site apps stay on their domains. Every top-level load of an app's container must be on the app's domains or its sign-in domains. A closed app's container loads nothing (`apps/firefox/chrome/store/sites.ts`).
- Tweaks run in a sandbox that the parent process decides on, never the frame.
- A memory write needs the app's main document, its domains and your grant (`apps/firefox/chrome/store/site-frames.ts`).

## Widgets, actions and workflows

### The harvest

The harvest runs in a container with no network, a read-only file system, all capabilities dropped, and memory and process limits.

### The kernel fetches for it

`packages/kernel/src/workflows/access.ts`:

- http(s) only, no credentials;
- declared domains only, unless the widget or action asks for open web reads (then capped at 100 per run);
- local addresses refused after DNS resolution;
- size and redirect caps.

### Outflow rules on every run

Widgets with code the agent wrote, and workflows, run their code with no tool call of the agent, so the outflow rules never read that code. (The widgets of tier 2, Ressac's starters and code-free ones, run only shipped code.) A value the agent writes into a widget's or a workflow's code leaves with its next run when no window read it and it has no secret shape, when it is cut into pieces too short to match, or when the code rewrites it (reversed, encoded, computed): the rules read each address, not how the code built it. It stays bounded by the domains you granted it. Limits: [Known limits › Tier 3](limits.md#widgets-workflows-and-actions).

Every address it fetches or reads for a run, and every search, also goes through outflow rules 1 and 2, against what every window read (`packages/kernel/src/workflows/run.ts`).

- A hit stops the run, with no card mid-run. The widget or action shows why (« Lecture refusée : son adresse contient une adresse e-mail. Rien n'a été envoyé. »).
- A search is refused alone, as before.
- Left out of the check:
  - what the agent was shown only of that widget's or action's own data (its harvest may fetch it back);
  - a string that only looks random (a feed's channel id), unless a window read it elsewhere.
- The secret shapes (keys, cards, IBAN…) are never left out. So a widget cannot put an API key with a secret shape (a Google `AIza…` key, `sk-…`) in its addresses: that fetch is refused on every run. The agent's widget guide tells it to pick another source (an RSS feed, a public page).

### Accounts and display

- Reading with your accounts needs a grant per widget or action.
- A widget's display has a CSP with no network, and Trusted Types (`apps/firefox/chrome/window/widget-frame.ts`).

### Agent-written frames

Widget displays, site homes and action components (`apps/firefox/chrome/window/remote-frame.ts`, `apps/firefox/chrome/agent/frame-actor.ts`):

- They run in a shared web content process like an ordinary page, not in the parent process.
- They run from copies under the profile's `chrome` folder, behind a per-launch random address.
- They cannot open another application (`mailto:`, app schemes) nor go fullscreen: refused explicitly.
- A frame whose document is not sandboxed (a null principal in that process) gets no data.
- When that process dies, the frames load again in a new one, at most three times a minute each, then stay empty.

## Collected widget data reaches the agent only with your consent

`packages/kernel/src/mcp/server.ts`.

**The card.** `widget_data` and a run's detail first put up the « Montrer les données à l'agent ? » card: no / for this conversation / always for this widget.

- `harvest_widget` puts it up before running a widget that reads with your account.
- A public widget runs with no card. Without your consent, the agent gets only its status, never its data or log.
- Without consent, `widget_shape` and `check_resume` work on the widget's `example.json` only.

**« Always for this widget »** holds for the sources the widget declared when you gave it. It asks again for a widget whose sources change, that you remove in Ressac, or whose grant you withdraw.

**Grants are tied to the code.** The hash covers every file a harvest stages: `widget.json`, the workflow, `harvest.mjs` and the files it imports. Not `display.html`, which the harvest never gets (`packages/kernel/src/widgets/harvest.ts`).

- **A widget that reads with your account.** Once the agent rewrites any of those files, or deletes and recreates the widget, nothing runs with your account until you approve the grant card again (« Le code a changé depuis votre accord »). That new grant drops « always » and this conversation's « oui » for its data.
- **A widget without an account.** Its reads approval is tied to the same hash. Once the agent rewrites its code, or deletes and recreates it under the same id with other code, it does not run until you approve its reads card again. That approval drops « always » and this conversation's « oui » too.
- A reads approval stored by 0.1.30 or older, whose hash had `display.html`, still counts for the same code, and is moved to the new hash.
- A widget recreated with the very same code keeps its approval: it runs the same code.

## Connexions (Agenda, Mails)

`apps/firefox/chrome/connections/read.ts`, `apps/firefox/host/connections.ts`.

- Once you connect them in Réglages › Connexions, Ressac reads, outside the VM and with the space's login session, at fixed addresses:
  - the calendar addresses you add;
  - Gmail's unread feed;
  - Outlook web's inbox (in an invisible page).
- What it reads is kept in Ressac's data folder (`connections/`), never in a widget's folder. No agent tool, widget or harvest reads it.
- The text of webmail pages and of the sensitive sites (bank, health, tax, chats, password vaults, account pages: `packages/kernel/src/access/sensitive.ts`) is never kept in the history; their visit is.

## Ressac's own interface

- The sidebar, panels, widgets and site homes load nothing from the web, and have WebRTC denied (`apps/firefox/chrome/store/ui-network.ts`).
- The agent-written frames have no `RTCPeerConnection` at all, nested frames included (`apps/firefox/chrome/agent/frame-actor.ts`).

## The external design-mode server

It listens on `127.0.0.1`, refuses any request with an Origin header, checks Host against DNS rebinding, then checks a per-client token (`packages/kernel/src/design/external-server.ts`).
