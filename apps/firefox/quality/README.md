# Quality journeys

The catalogue of what a user does with Ressac, area by area, and what they must see on screen. It is the source of
truth for the quality agent: before a merge into `main` and before a release, it replays these journeys on the real app,
with the owner's real accounts, and checks that screens keep their shape. The e2e suite (`e2e/`, fakes everywhere) stays
the fast gate; these journeys catch what only shows in real use.

- `journeys/<area>/<id>.md`: one card per journey, in French, as a user would do it.
- `areas.json`: which source files belong to which area, so a branch run replays only the areas it touches.
- Scripts come later, one per stable card: `quality/<area>/<id>.quality.ts`, named in the card's `script` field.
- A journey that needs no real account nor machine is an e2e test instead, named in the card's `e2e` field (`e2e: e2e/<file>`); the recap lists it under « Couvert par e2e », never under « pas encore de script ».

Screenshots and recaps never go in this repository (it is public): they live outside the repository, in the folder `RESSAC_QUALITY_DIR` names.

## A card

```markdown
---
id: agent-retry-narrow-panel          # unique, also the file name
area: agent                           # one of the folders of journeys/
platforms: [mac, linux, windows]      # where the journey runs
accounts: [claude]                    # real accounts it needs (list below); [] for none
script: workshop/workshop-fresh-machine.quality.ts   # once written, relative to quality/
e2e: e2e/agent-chat.e2e.ts            # instead of script: the e2e file that covers it (no real account nor machine needed)
continuity: [agent-panel-narrow]      # screens (list below) this journey shows; their reference images
priority: true                        # caught a past defect, or a core flow: scripted first
tier: release                         # optional: slow journey, replayed only by --full or --scope release (the script's `tier` option is what the runner reads)
catches:                              # past defects this card would have caught, short French labels
  - « Réessayer » caché dans un panneau de l'agent étroit (0.1.41)
---

# Title

## Avant
State before the first step: data, accounts, build (dev or packaged), what must be running or not.

## Étapes
1. What the user does, one action per line.

## À voir
- What must be on screen, with the UI's own French texts in « » (copied from `locales/fr/*.ftl`).
```

A text that changes with the system is written with its macOS value and says that it follows the system, for example
« Touch ID (mot de passe de session sur Linux, Windows Hello sur Windows) » or « ⌘T (Ctrl+T sur Linux et Windows) ».
Scripts take such texts from `e2e/platform.ts`, never hard-coded.

## Statuses (in the recap)

- **OK**: every « À voir » line was seen.
- **Cassé**: a line was not seen, with the screenshot. A journey failing twice in a row blocks; failing then passing is
  reported as a flake.
- **Pas vérifié**: the journey could not run, with the reason (account logged out, platform not available, step the
  agent may not do).
- **Changement à valider**: a continuity screen differs on an area the branch touches: before/after, for the owner to
  accept. On an area the branch does not touch, a difference is **Cassé**.

## Accounts

The owner's real accounts, copied into a throwaway profile and machine for each branch run, logged in once in the
dedicated OS user for release runs. Never the owner's own Ressac, profile, `~/Ressac`, `~/.ressac-vm` or installed app.

| Name | What |
| --- | --- |
| `claude` | the owner's Claude subscription, through the agent; turns bounded per run |
| `codex` | a ChatGPT subscription for Codex, if one is logged in; otherwise the journey is « Pas vérifié » |
| `google` | Google, logged in (search, account avatar) |
| `youtube` | YouTube, logged in |
| `github` | GitHub, logged in |
| `webmail` | the owner's webmail (Gmail), read only |
| `meet` | Google Meet, only in the empty room the owner created for the agent |

Wikipedia and local test pages need no account.

### What the agent may and may not do with these accounts

- Allowed: browse logged in on the owner's sites; use the owner's Claude subscription for the agent, bounded per run;
  read pages.
- Sync is tested only in a throwaway folder, never the owner's real vault.
- Passwords and passport: fake entries only.
- Forbidden: send a message or an email, post anything, buy, call someone, change an account setting.
- Meet: only in an empty room the owner created for the agent.
- Never screenshot a mailbox page: assert its title only.

A step that would break one of these rules is not done: the journey says « Pas vérifié » for it, or moves it to the
« à tester par toi » list of the recap.

## Continuity screens

Screen ids for the `continuity` field. Each is captured per platform, light and dark, on the dev build with the fixed
test profile (fake tabs, spaces, widgets, frozen dates, reduced motion, fixed window size).
The screens scripted so far are in `continuity/screens.ts`; each run compares them with
`<RESSAC_QUALITY_DIR>/references/<platform>/<screen>-<theme>.png`. A screen with no reference yet, or that changed on an
area the branch touches, is « Changement à valider »: `corepack pnpm --filter firefox-ressac run quality:accept <run folder> <screens…|all>`
makes the run's captures the new references.

| Id | Screen |
| --- | --- |
| `sidebar` | the sidebar: essentials, pinned, tabs, space chips |
| `sidebar-agent-section` | the sidebar's « Agent » section with an agent tab |
| `tab-context-menu` | the right-click menu of a tab |
| `space-modal` | « Nouvel espace » / « Réglages de l'espace » |
| `command-bar` | ⌘T open, empty field |
| `command-bar-text` | ⌘T with a few letters typed and their results |
| `command-bar-ask` | ⌘T in « Demander » |
| `home` | the home page: « Votre journée », weather, widgets |
| `home-ai-off` | the home page in Navigateur mode |
| `agent-panel-wide` | the agent panel at its default width |
| `agent-panel-narrow` | the agent panel at its minimum width |
| `agent-chat` | a discussion with an answer, a tool line and the composer |
| `agent-login` | « Connectez votre compte … » |
| `access-card` | « L'agent veut lire l'onglet … » |
| `address-card` | « L'agent veut ouvrir une adresse qu'il a écrite lui-même » |
| `search-band` | the agent's search band over its tab |
| `apps-page` | Applications |
| `site-app-window` | a site app's window with its bar |
| `settings-general`, `settings-agent`, `settings-ai`, `settings-workshop`, `settings-data`, `settings-privacy`, `settings-shortcuts`, `settings-about`, `settings-passport`, `settings-passwords`, `settings-connections`, `settings-sync` | each Réglages section |
| `welcome` | each page of the first-launch welcome |
| `release-notes` | « Nouveautés » |
| `update-card` | « Ressac … est prête » in the sidebar |
| `notice-card` | a start-up notice card in the sidebar (error reports, session set aside) |

## The area map (`areas.json`)

`{ "<area>": ["<glob>", …] }`. A glob that starts with `packages/` is relative to the repository root (for example
`packages/kernel/src/container/**`); every other glob is relative to `apps/firefox/`. A changed file selects every area
whose globs match it; a file in several areas selects them all. Every product folder of the app (`chrome/`, `ui/`,
`host/`, `core/`, `shared/`, `locales/`, `src/`, `scripts/`, `vm-driver/`, `configs/`) and `packages/kernel/src/` is
covered by at least one area; a new file outside every glob runs every area until the map covers it.

The lab features (actions, workflows and watches, design mode, external MCP, agent apps, site apps) are in `apps`.

## Running

`corepack pnpm --filter firefox-ressac run quality -- --scope branch [--areas a,b|none]` replays the journeys of the
areas the branch touches (`areas.json` over `git diff main...HEAD`), on the dev build, on this machine. It needs a build
newer than the branch's last source commit (`build:ui`, never run during the run) and takes the run lock: one run at a
time. Each run is isolated (own temp profile and data dir, machine home, container name and ports, no Sentry). Its
journeys share one machine, wiped before and after the run (a session finding it in any state but Stopped starts a new
one; `machine.log` in the run folder says which). A failed journey is retried once. The exit code is 1 as soon as one journey is **Cassé**: that is a result.

Two tiers: a merge run skips the `tier: release` journeys, which then show under « Pas vérifié » with « passage de release ». `--full` (with `--scope branch`) replays them for the selected areas; `--scope release` replays every area, both tiers, and refuses `--areas` and `--full`.

`corepack pnpm --filter firefox-ressac run quality:accept <run folder> <screens…|all>` makes a run's captures the new
references (the owner's call, never the agent's).

Without Docker (Linux, Windows) no workshop volume holds the owner's Claude login: the agent journeys say « agent non
connecté à Claude ». Once, by hand, `corepack pnpm --filter firefox-ressac run quality:login` opens a visible Ressac on a
fresh quality machine: sign Claude in from the panel, then finish Claude Code's first run in the terminal view (>_). The
machine's home volume then goes to `<quality root>/agent-home.tar` (mode 600, it holds the login); every new quality
machine imports it, and each session puts the refreshed login back there.

Each run goes to `<quality root>/runs/<date>-<branch>/`: `recap.md` (statuses, screenshots, before/after for
« Changement à valider », the cards with no script yet under « Pas vérifié (pas encore de script) », those an e2e file covers under « Couvert par e2e »), `results.jsonl`,
`vitest.json`. The quality root is `~/.ressac-quality`, or `RESSAC_QUALITY_DIR`; it is refused inside the repository.
References are in `<quality root>/references/<mac|linux|windows>/`.

Packaged build: `--scope release --build packaged --app <path>` runs only inside the user `ressacqa` (macOS, Linux or Windows), on an app (`Ressac.app`, an `.AppImage` or an installed `ressac.exe`) in its home (exit 2 anywhere else), with its real profile and its own machine, never wiped. Test hooks and continuity are « Pas vérifié ». After a packaged run, ressacqa's profile keeps the test prefs (reduced motion, no telemetry, `marionette.port`, no GMP updates): Firefox copies user.js into prefs.js, and restoring user.js does not undo that.

Release pass, from the owner's account: `corepack pnpm --filter firefox-ressac run quality:release -- <version> <dmg> [--skip mac|update|linux|windows]...` (`--skip mac` skips both Mac sides, packaged and dev). It refuses a DMG of another version (read from the mounted app's Info.plist), then fills `~/.ressac-quality/runs/<stamp>-<version>/`:
- `mac-packaged/`: a git bundle of HEAD (commit first) and the DMG go to `ressacqa@localhost` over ssh (key auth, BatchMode); there it updates `~/ressac-src`, runs `corepack pnpm install --frozen-lockfile`, copies the app to `~/Applications/Ressac.app`, and runs the packaged pass through a one-shot LaunchAgent in ressacqa's GUI domain (a plain ssh session has no unlocked keychain), up to 90 min. Needs ressacqa's graphical session open, its own Ressac quit, and node + corepack on its login shell's PATH (`~/.zprofile`). With its Ressac closed, a machine a killed pass left up (Lima `Running` or `Broken`) is forced down with the app's own `limactl stop -f`, and an `owner` file of a dead pid goes.
  A packaged pass switches ressacqa's agent engine, mode, view and language for the pass and keeps `ressac-settings.quality-backup.json` until a clean close; the next packaged pass restores it.
- `mac-dev/`: the dev build's continuity screens (`--scope release --areas continuity`).
- `update/`: the A→B journey (`quality/update/update-mac-a-to-b.quality.ts`) in a throwaway Tart clone `ressac-quality-<stamp>` of `ressac-test` (deleted at the end; leftovers with that prefix go first). A = `RESSAC_QUALITY_UPDATE_A` (the previous release's DMG, required), B = `update.xml` + MAR in `RESSAC_QUALITY_UPDATE_B` (default: the DMG's folder; its `displayVersion` must be `<version>`), served in plain http on 192.168.64.1, nothing uploaded. The user's path: À propos, « Redémarrer maintenant », Ressac reopens itself. One clone run at a time (`update-vm.lock`). About 1 min end to end (48-54 s measured, clone boot included).
- `linux/`: pulled from the PC (`RESSAC_QUALITY_PC`, the host name; unset → « pas reçu »): `scp -r ressacqa@<pc>:~/quality-out/<version>` over ssh (key auth, BatchMode, 15 s connect timeout). The PC's packaged pass is run there by hand beforehand, in its user `ressacqa`, on the AppImage (its version is read from the AppImage's desktop entry, `X-AppImage-Version`): `RESSAC_QUALITY_DIR=~/quality-out/<version> node quality/run.ts --scope release --build packaged --app ~/Applications/Ressac-<version>-x86_64.AppImage`; keep one run in that folder.
- `windows/`: run from here in the Windows VM on the PC (`RESSAC_QUALITY_WINDOWS`, `<host>:<port>` as the PC sees it, e.g. `localhost:2222`; ssh goes through `ressacqa@<RESSAC_QUALITY_PC>`). The installer is taken from the PC's `~ressacqa/Applications/Ressac-<version>-win64-setup.exe`, installed silently in `%LOCALAPPDATA%\RessacQuality` over the previous one, and the pass runs as a scheduled task in `ressacqa`'s open desktop (ssh alone has none). A missing condition (VM off, desktop closed, Ressac open, not in Hyper-V Administrators) is « pas reçu » with its reason. Once, by hand, in the VM: a standard `ressacqa` account signed in automatically, OpenSSH with the Mac's and the PC's keys, git, Node 22 and corepack, Hyper-V on with `ressacqa` in its administrators, a Ressac opened there once with Claude Code signed in.

Prerequisites: ressacqa's graphical session open and its Ressac closed; node 22 (nvm) on its login shell's PATH; the QA accounts signed in and Claude Code's first run done in its terminal view; a fresh `build:ui` for `mac-dev`; Tart with the `ressac-test` base VM. Environment: `RESSAC_QUALITY_UPDATE_A` (required for the update side), `RESSAC_QUALITY_UPDATE_B` (optional), `RESSAC_QUALITY_PC` (Linux and Windows sides), `RESSAC_QUALITY_WINDOWS` (Windows side).

A side that could not run leaves a `reason.txt`; the command ends with each side's state.
