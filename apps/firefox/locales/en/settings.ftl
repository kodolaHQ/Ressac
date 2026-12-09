# The Settings page.

settings-title = Settings
settings-nav-label = Settings sections
settings-section-general = General
settings-section-agent = Agent
settings-tier-group = Usage level
settings-ai-switch = AI
settings-ai-switch-note = The agent in Browser mode, the passport, widgets and search by meaning. Off, Ressac starts neither its workshop nor its models.
settings-lab-switch = Lab (experimental)
settings-lab-switch-note = The Workshop, workflows and watches, actions, apps, design mode and the external MCP. Needs AI. Turning it off stops what runs, without erasing anything.
settings-agent-view = Agent display
settings-agent-view-chat = Chat
settings-agent-view-terminal = Terminal
settings-agent-view-help = The terminal stays at hand in every conversation: Advanced mode.
settings-lab-off = This feature is part of the lab: Settings › Agent › Usage level.
lab-card-title = Turn the lab on?
lab-card-intro = The lab opens Ressac's experimental features. They go further than AI, and their protections have known limits:
lab-card-atelier = The Workshop gives the agent a terminal: it runs commands and reads the workspace without masking.
lab-card-code = Workflows, watches and actions run code the agent wrote, which the outflow rules do not review.
lab-card-apps = Site apps run with your accounts; design mode and the external MCP let another program talk to Ressac.
lab-card-devtools = run_js and the developer tools act in a page without asking for each send.
lab-card-more = The full list is in docs/security/limits.md, under Labo.
lab-card-cancel = Cancel
lab-card-accept = I understand, turn it on
settings-section-ai = Local AI
settings-section-workshop = Workshop
settings-section-data = Data
settings-section-privacy = Privacy
settings-section-shortcuts = Shortcuts
settings-section-about = About
settings-mask-title = Masking
settings-mask-promise = Your passwords stay in Ressac.
settings-mask-promise-mine = On your own sites, the agent sees labels instead of your codes, numbers (IBAN, card, social security, ID…), phone numbers, e-mail addresses and everything you put in your passport, such as your name or your address. Your own sites are sensitive sites and your passport's sites when you open them yourself, your history and your memories.
settings-mask-promise-web = Everywhere else, including the pages the agent opens itself, only codes, IBANs, cards, ID and social security numbers are masked.
settings-mask-promise-never = Never masked: a first name alone, a value written in an unusual way, and what you type in the terminal.
settings-mask-limits = What you type in the agent's terminal, the agent sees. When Ressac fills a value on a site, that site can read it, as if you had typed it yourself. If a message names several people or addresses, the agent can guess which one is yours: it is the one it sees masked.
settings-group-extensions = Extensions
settings-quarantine-extensions-label = Extensions off sensitive sites
settings-quarantine-extensions-help = Your extensions do not run on your banks, webmail and other sensitive sites. To allow one: Manage extensions › « … » on the extension › « Manage » › « Run on sites with restrictions » › « Allow ».
settings-group-permissions = Permissions
settings-permissions-search = Search for a site
settings-permissions-no-match = No site matches.
settings-danger = Danger zone

settings-checking = Checking…
settings-error = Error: { $error }
settings-agent-silent = The agent is not responding
settings-agent-silent-sentence = The agent is not responding.

settings-agent-logged-in-account = Signed in ({ $account })
settings-agent-logged-in = Signed in
settings-agent-logged-out = Not signed in
settings-agent-docker-absent = Docker is not running: see Workshop.
settings-agent-no-container = The agent's workshop is not started: see Workshop.
settings-agent-not-downloaded = Not downloaded yet: it will be at the first sign-in or when the agent first opens.
settings-agent-device-code = Open the sign-in page and enter the code
settings-agent-device-waiting = Waiting for sign-in…
settings-agent-device-interrupted = the sign-in by code was interrupted, start again
settings-agent-panel-login = Claude Code asks you to sign in in the agent panel; otherwise, type /login.
settings-agent-codex-login = Sign in with your ChatGPT subscription: a code to enter on OpenAI's site.
settings-agent-open-chats = Conversations that are already open keep going until they restart.
settings-agent-device-open = Copy the code and open the sign-in page
settings-agent-login = Sign in
settings-agent-logout = Sign out
settings-agent-account = Account
settings-lock-title = Workshop lock
settings-quarantine-title = Quarantine
settings-quarantine-help = In quarantine: the agent no longer sees them, you read them in { -file-manager }.
settings-quarantine-restore = Give back to the workshop

settings-ai-intro = A small AI runs on your { -computer }, alongside the agent: it finds your pages by their meaning for { -key-command } Ask. It is free and nothing it reads leaves your machine. It uses one model, which Ressac downloads and runs itself.
settings-starting = Starting…
settings-ai-model-failed = Download failed: { $reason }. Another try at the next launch.
settings-ai-search-model = Search model
settings-ai-search-detail = EmbeddingGemma (Google), 334 MB: finds the pages of your history for { -key-command } Ask.
settings-ai-writer = Writing
settings-ai-writer-none = No account connected
settings-ai-writer-workshop-stopped = The workshop is not started
settings-ai-writer-connect = Connect an account
settings-ai-writer-via-subscription = { $agent } (subscription)
settings-ai-writer-via-api = { $agent } (API key)
settings-ai-writer-via-ollama = { $agent } (Ollama)
settings-ai-writer-via-own = Your model ({ $model })
settings-ai-writer-own = Your model
settings-ai-writer-auto = Automatic
settings-ai-writer-unavailable = { $writer } unavailable, Automatic used
settings-ai-writer-silent-local = { $writer } not answering, { $fallback } used instead
settings-ai-writer-silent-none = { $writer } not answering: writing fails, nothing is sent to an online model instead
settings-ai-writer-model = Writing model
settings-ai-writer-model-help = The model of Your model that writes. A small model answers faster; the agent's stays the same.
settings-ai-writer-model-same = { $model ->
    [none] Same as the agent
   *[other] Same as the agent ({ $model })
}
settings-ai-writer-model-unlisted = { $name } (not in the list)
settings-ai-writer-model-gone = { $name } is no longer offered: writing will fail. Choose another model.
settings-ai-writer-help = The AI that sorts and summarizes for your widgets and watches.

settings-pill-installed = installed
settings-pill-absent = missing
settings-pull-download = Download
settings-pull-progress-unknown = Downloading…
settings-pull-progress = Downloading { $percent }%

settings-workshop-name = Agent workshop
settings-workshop-started = Started
settings-workshop-stopped = Stopped
settings-workshop-absent = Workshop not created yet: it is built the first time the agent opens.
settings-workshop-docker-absent = { PLATFORM() ->
    [macos] Docker (OrbStack)
   *[other] { -docker-app }
} is not running or not installed.
settings-workshop-restarting = Restarting…
settings-workshop-rebuilding = Rebuilding… (a few minutes)
settings-workshop-confirm-restart = Running agents and apps stop, then the agents start again.
settings-workshop-confirm-rebuild = Rebuilding reinstalls Claude Code and Codex and takes a few minutes. Running agents and apps stop; your projects and the Claude and Codex sign-ins stay.
settings-workshop-machine-running = Running
settings-workshop-machine-stopped = Asleep, it starts when the agent needs it
settings-workshop-machine-starting = Starting…
settings-workshop-machine-absent = Not downloaded yet
settings-workshop-machine-removed = Removed. It only comes back if you install it (about 275 MB).
settings-workshop-machine-install = Install the machine
settings-workshop-machine-downloading = Downloading the workshop: { $percent } %
settings-workshop-machine-downloading-unknown = Downloading the workshop…
settings-workshop-machine-error = Broken
settings-workshop-machine-usage = { $memory } GB of memory · { $disk } GB on disk
settings-workshop-machine-usage-disk = { $disk } GB on disk
settings-workshop-machine-idle-label = Stop the machine after
settings-workshop-machine-idle-option = { $minutes ->
    [5] 5 min idle
    [60] 1 h
   *[other] { $minutes } min
}
settings-workshop-machine-idle-help = The longer the machine stays on, the faster the agent answers, but it keeps the memory it took until it stops.
settings-workshop-machine-waiting = Ready: it will take over once the agent has no open session.
settings-workshop-machine-switch = Switch now
settings-workshop-machine-confirm-switch = Open agent sessions stop.
settings-workshop-machine-retry = Try again
settings-workshop-machine-remove = Remove the machine
settings-workshop-machine-label = Machine
settings-workshop-machine-remove-help = Frees its disk space. Your Claude and Codex sign-ins are kept.
settings-workshop-machine-confirm-remove = Running agents and apps stop. Your Claude and Codex sign-ins are kept. It will only be downloaded again (about 275 MB) when you click “Install the machine”.
settings-workshop-hyperv-enable = Turn on the Workshop
settings-workshop-hyperv-label = Hyper-V
settings-workshop-hyperv-disable = Turn off the Workshop
settings-workshop-hyperv-disable-help = Also takes back the Hyper-V rights given to your account.
settings-workshop-hyperv-confirm-disable = Running agents and apps stop and the machine is removed. Your Claude and Codex sign-ins are kept. Windows will ask for your permission.
settings-workshop-machine-force-remove = Remove anyway
settings-workshop-machine-confirm-force-remove = The machine no longer starts, its Claude and Codex sign-ins cannot be saved. Remove it anyway? You will have to sign in again.
settings-docker-start = Start { $app }
settings-docker-install = Install { -docker-app }
settings-restart = Restart
settings-rebuild = Rebuild
settings-cancel = Cancel

settings-telemetry-label = Send errors
settings-crash-reports-label = Attach Firefox's crash reports
settings-crash-reports-help = Off by default. A crash report holds a piece of Ressac's memory at the moment of the crash: it can contain parts of the open pages. It also needs errors to be sent.
settings-telemetry-unavailable = This version sends nothing.

settings-language-label = Language
settings-language-system-named = { PLATFORM() ->
    [macos] Mac language ({ $name })
   *[other] System language ({ $name })
}
settings-language-system = { PLATFORM() ->
    [macos] Mac language
   *[other] System language
}
settings-language-agent-note = The agent will speak { $language } from its next session.
settings-engine-label = Search engine
settings-engine-help = The agent searches with this engine too. An engine that asks for an account may get in its way.
settings-engine-other = Other…
settings-engine-custom-label = Search address
settings-hints-label = Tips
settings-hints-help = Advice on the home page and the first time you open the agent, design mode and actions.
settings-start-home-label = Open on the home page
settings-start-home-help = At launch, each window shows the home page instead of the last tab seen. Tabs stay open.
settings-default-browser-label = Default browser
settings-default-browser-help = Links from other apps open in Ressac.
settings-default-browser-is = Default
settings-default-browser-set = Make default
settings-aura-motion-label = Moving aura
settings-aura-motion-help = The aura drifts slowly behind Ressac's pages. Off, it stays still everywhere.
settings-save-memory-label = Save memory
settings-save-memory-help = Essentials load on first click and may be unloaded when memory runs short, except messaging and calendar ones allowed to notify, kept loaded for their notifications (change it in their menu); widgets and the search index wait for memory to be calm; the aura stays still unless you chose it. How essentials load at launch changes at the next start. Up to 2 GB less at launch. On by default on 8 GB { -computers }.
settings-spellcheck-label = Spellcheck
settings-spellcheck-help = Checks spelling in text fields (Gmail, forms…).
settings-appearance-label = Appearance
settings-appearance-system = { PLATFORM() ->
    [macos] Like the Mac
   *[other] Like the system
}
settings-appearance-light = Light
settings-appearance-dark = Dark
settings-sidebar-label = Navigation bar
settings-sidebar-left = On the left
settings-sidebar-right = On the right

settings-about-version = Version
settings-about-update = Update
settings-about-release-notes = What's new
settings-about-replay-welcome = Replay the welcome
settings-about-advanced = Advanced browser settings
settings-about-update-check = Check for updates
settings-about-update-restart = Restart now
settings-about-update-download = Download the latest version
settings-credits = Credits
settings-credits-built-on-before = Ressac is built on
settings-credits-built-on-after = by Mozilla and shares its license, the MPL 2.0.
settings-credits-licenses-before = It bundles Node.js, node-pty and llama.cpp (MIT license) and the Geist and Funnel Display fonts (OFL license). Local AI runs through llama.cpp with Google's EmbeddingGemma model (Gemma Terms of Use), downloaded on demand. Agents use Claude Code or Codex with your own account. The full licenses are in the app, in the folder
settings-agent-domains = Domains the agent may reach
settings-agent-domains-help = One domain per line (`*.example.com` for its subdomains). The agent can also reach Claude, OpenAI, npm, PyPI and GitHub.
settings-agent-domains-ignored = Ignored: { $line }
settings-agent-sites-title = Sites the agent is signed in to
settings-agent-sites-help = The sites you opened when the agent handed you the page, for example to sign in. Your session stays open there in the agent's profile, which it can use in its searches.
settings-agent-sites-logout = Sign out
settings-data-reset-label = Reset Ressac
settings-data-reset-help = Puts your data away in a backup and starts over. Your passports are kept: to delete one, go to Settings › Passport.

## Settings › Passport (design § 9.5).

settings-section-passport = Passport
settings-passport-no-space = No space
settings-passport-profiles = Connection profile
settings-passport-intro = What you put here is hidden from the agent in all your sources, even what has no recognisable shape, like your name or your address. The agent only sees a label, for example { $label }, and Ressac fills in the real value itself, once you agree.
settings-passport-locked-title = Passport “{ $profile }” locked
settings-passport-locked-text = { PLATFORM() ->
    [macos] It is encrypted on this Mac and its key is in the macOS keychain.
   *[other] It is encrypted on this { -computer } and its key is in { -key-store }.
} Locked, it still masks: { -reauth } only protects access to your values.
settings-passport-empty-title = Passport “{ $profile }” empty
settings-passport-unlock = Unlock with { -reauth }
settings-passport-touchid = open your passport “{ $profile }”
settings-passport-caption = Your passwords are not in it: they stay in Ressac's password manager.
settings-passport-unlocked = Unlocked · locks again in { $minutes }:{ $seconds }
settings-passport-lock = Lock
settings-passport-add = Add an item
settings-passport-group-identite = Identity
settings-passport-group-contact = Contact details
settings-passport-group-banque = Bank
settings-passport-group-documents = Documents
settings-passport-group-autre = Other
settings-passport-field-nom = Your name
settings-passport-field-naissance = Date of birth
settings-passport-field-proche = A relative's name
settings-passport-field-adresse = Postal address
settings-passport-field-tel = Phone
settings-passport-field-email = E-mail
settings-passport-field-iban = IBAN
settings-passport-field-piece = ID document number
settings-passport-field-secu = Social security number
settings-passport-field-plaque = Licence plate
settings-passport-field-libre = Other item
settings-passport-origins = Fillable on: { $sites }
settings-passport-no-origin = No site: every fill asks for { -reauth }
settings-passport-agent-sees = The agent sees { $label }
settings-passport-also = · also “{ $variants }”
settings-passport-show = Show
settings-passport-hide = Hide
settings-passport-edit = Edit “{ $field }”
settings-passport-footer = With sync on, it goes to your linked devices, end-to-end encrypted and re-encrypted on each (profiles of public spaces only). The agent has no tool to list this passport: it only sees the labels of the values it comes across.
settings-passport-welcome = Your passport is empty. Start with your name and your address: Ressac cannot recognise them on its own.
settings-passport-add-name = Add my name
settings-passport-add-address = Add my address
settings-passport-add-other = Add another item
settings-passport-editor-add = Add an item
settings-passport-editor-edit = Edit “{ $field }”
settings-passport-type = Type
settings-passport-value = Value
settings-passport-given = First name(s)
settings-passport-family = Last name
settings-passport-variants = Other spellings
settings-passport-variants-help = Ressac hides them too: an abbreviation, a usual name, a former address.
settings-passport-variants-example = e.g. C. Fontaine, then Enter
settings-passport-origins-label = Fillable on
settings-passport-origins-help = On these sites, Ressac can fill it in once you agree. Elsewhere, { -reauth } is asked as well.
settings-passport-origins-example = e.g. impots.gouv.fr, then Enter
settings-passport-chip-remove = Remove “{ $value }”
settings-passport-preview = The agent will see: { $label }
settings-passport-delete = Delete
settings-passport-cancel = Cancel
settings-passport-save = Save
settings-passport-keep = Keep
settings-passport-ok-iban = Valid IBAN (check digits correct)
settings-passport-ok-secu = Valid number (key correct)
settings-passport-problem-iban-short = Incomplete IBAN
settings-passport-problem-iban-key = The check digits do not match: check the IBAN.
settings-passport-problem-secu-short = 15 digits, key included
settings-passport-problem-secu-key = The key does not match.
settings-passport-problem-tel = 10 digits, or +33 …
settings-passport-problem-email = Incomplete address
settings-passport-problem-plate = Format AB-123-CD
settings-passport-problem-date = A past date, please.
settings-passport-problem-name = Enter a first name and a last name.
settings-passport-problem-address = Enter at least a number and a street.
settings-passport-problem-piece = 6 to 20 letters or digits.
settings-passport-problem-too-short = Too short to be recognised without mistakes: at least 4 letters or digits, one of them a letter.
settings-passport-problem-too-short-digits = Too short to be recognised without mistakes: at least 6 digits.
settings-passport-problem-duplicate = This item is already in your passport.
settings-passport-problem-origin = This site does not look like a valid address.
settings-passport-problem-full = This passport is full: 200 items at most.
settings-passport-problem-variants-full = 10 spellings at most.
settings-passport-problem-origins-full = 20 sites at most.
settings-passport-problem-long = Too long: { $max } characters at most.
settings-passport-problem-malformed = This item is malformed: cancel, then start again.
settings-passport-warning-email-domain = The domain stays visible to the agent, unless you add it too.
settings-passport-warning-one-word = This word will be hidden everywhere in your sources, even when it is not about you.
settings-passport-delete-confirm = Delete “{ $field }”? The agent will again be able to read this value where it shows, unless it has a recognised shape (IBAN, phone…).
settings-passport-saved = Saved.
settings-passport-uncovered = { $n } open agent conversation(s) may have read this item in clear before it was added: they are marked “not covered”. To be covered, start a new conversation.
settings-passport-save-failed = Saving failed. Your changes are still here: try again.
settings-passport-save-invalid = Ressac refused this item: check it, then try again.
settings-passport-dropped = { $n } item(s) could not be read.
settings-passport-stale = This passport changed in another window: open it again.
settings-passport-discarded = Locked: your unsaved changes were discarded.
settings-passport-newer = This passport was saved by a newer version of Ressac. Update Ressac to edit it.
settings-passport-unreadable = This passport can no longer be decrypted: its key is no longer in { -key-store }, or it changed. If you restore the original keychain, it will be readable again at the next launch.
settings-passport-kept = This passport no longer belongs to any space. It still masks its data.
settings-passport-move = Move to…
settings-passport-remove = Delete this passport
settings-passport-remove-confirm =
    { $n ->
        [1] Delete this passport and its item? The agent will be able to read it again where it appears.
       *[other] Delete this passport and its { $n } items? The agent will be able to read them again where they appear.
    }
settings-passport-remove-confirm-unread = Delete this unreadable passport? It will be erased from this { -computer }: restoring the keychain will no longer make it readable.
settings-passport-touchid-delete = delete your passport
settings-passport-touchid-move = move your passport
settings-passport-touchid-restart = recreate your passport
settings-passport-restart = Start over with an empty passport
settings-passport-restart-confirm = The old file will be kept next to it, but Ressac will no longer be able to read it. Start over?
settings-passport-restart-failed = The passport could not be recreated: the old file is still there. Try again.
settings-passport-removed = Passport deleted.
settings-passport-remove-failed = Deleting failed: the passport is still on this { -computer }. Try again.
settings-passport-moved = Passport moved.
settings-passport-move-failed = Moving failed: nothing changed. Try again.
settings-passport-move-full = The destination passport would be full: 200 items at most.
settings-passport-move-copied = The items were copied, but this passport could not be deleted: try again.
settings-passport-move-unread = This passport holds unreadable items: delete it or keep it.

## Settings › Passwords: Firefox's saved logins.

settings-section-passwords = Passwords
settings-passwords-touchid = manage your passwords
settings-passwords-shared = Your passwords are shared by all your spaces.
settings-passwords-unlock = Unlock
settings-passwords-lock = Lock
settings-passwords-add = Add
settings-passwords-add-title = Add a password
settings-passwords-search = Search a site or a username
settings-passwords-site = Site
settings-passwords-username = Username
settings-passwords-password = Password
settings-passwords-no-username = No username
settings-passwords-show = Show
settings-passwords-hide = Hide
settings-passwords-copy = Copy
settings-passwords-copy-username = Copy username
settings-passwords-copied = Copied.
settings-passwords-edit = Edit
settings-passwords-delete = Delete
settings-passwords-delete-confirm = Delete the password of { $username } for { $site }?
settings-passwords-delete-confirm-anonymous = Delete the password for { $site }?
settings-passwords-keep = Keep
settings-passwords-save = Save
settings-passwords-cancel = Cancel
settings-passwords-empty = No saved passwords.
settings-passwords-empty-import = You can import another browser's in Settings › Data.
settings-passwords-go-import = Go to Data
settings-passwords-no-match = No password matches.
settings-passwords-refused = { -reauth-start } refused: nothing changed.
settings-passwords-primary = A Firefox primary password protects this profile: Ressac cannot manage your passwords.
settings-passwords-error-locked = The unlock expired: try again.
settings-passwords-error-origin = Enter a website's address, for example https://example.com.
settings-passwords-error-password = The password cannot be empty.
settings-passwords-error-duplicate = A password already exists for this username on this site.
settings-passwords-error-missing = This password no longer exists.
settings-passwords-error-write = Saving failed: nothing changed. Try again.
settings-passport-touchid-import = add addresses to your passport
settings-passport-import-open = Import from…
settings-passport-import-pick = Import the addresses of:
settings-passport-import-profile = In the passport:
settings-passport-import-none = No address saved in { $name }.
settings-passport-import-intro = Tick what you keep: { $name } saved these addresses.
settings-passport-import-me = Me
settings-passport-import-other = A relative
settings-passport-import-as = For this line
settings-passport-import-incomplete = { $n ->
    [one] 1 incomplete address ignored
   *[other] { $n } incomplete addresses ignored
  }
settings-passport-import-erase = Erase them from Firefox
settings-passport-import-later = Later
settings-passport-import-add = Add
settings-passport-import-done = { $n ->
    [one] 1 item added to your passport.
   *[other] { $n } items added to your passport.
  } Your name and address will be masked for the agent in your mail and accounts.
settings-passport-import-full = { $n ->
    [one] 1 item not added: the passport is full.
   *[other] { $n } items not added: the passport is full.
  }
settings-passport-import-invalid = { $n ->
    [one] 1 item not added.
   *[other] { $n } items not added.
  }
settings-passport-import-error = The add failed: nothing changed. Try again.
settings-passport-import-cancelled = Add cancelled: nothing changed.
settings-passport-import-close = Close
settings-passport-import-nothing = Everything was already in your passport.
settings-passport-suggest-label = Offer to add your addresses when you fill in a form
settings-passport-suggest-help = When you type an address in a form, a bar offers to add it to your passport ({ -reauth-bare } asked). Off, Ressac offers you nothing.
settings-passport-muted-label = Sites where not to offer
settings-passport-unmute = Remove { $site }

## Settings › Agent › Your model

own-title = Your model
own-help = A Ressac agent that uses the model of your choice. It searches, opens and reads pages, without clicking. With an online model (an Ollama cloud model, a remote API), it also fills in forms, with the same cards as Claude.
own-kind-ollama = Ollama on this { -computer }
own-kind-api = OpenAI-compatible API
own-ollama-url = Ollama address
own-api-url = API address (often ends with /v1)
own-api-key = API key (optional)
own-api-key-saved = Key saved in { -key-store }
own-api-key-delete = Delete the key
own-model = Model
own-model-typed = Or type its name
own-none = Choose a model to offer it in conversations.
own-on-mac = What the model reads and writes stays on your { -computer }; searches and opened pages go through the web like any browsing.
own-off-mac = This model is not on your { -computer }: what the agent reads and what you write to it are sent to { $host }. Your passport data stays masked.
own-check = Check
own-check-ok = Connected to { $model }.

# Settings › Connections
settings-section-connections = Connections
settings-connections-intro = Your calendars, Gmail and Outlook, on each space's home. Ressac reads them itself; the agent does not see them.
settings-connections-calendar-add = Add a calendar
settings-connections-calendar-name = Name (optional)
settings-connections-calendar-address = Secret iCal address
settings-connections-calendar-help = Where to find it?
settings-connections-help-google = Google: Settings › your calendar › Integrate calendar › Secret address in iCal format
settings-connections-help-outlook = Outlook: Settings › Calendar › Shared calendars › Publish a calendar › ICS
settings-connections-help-icloud = iCloud: Calendar › share › Public calendar
settings-connections-calendar-found = { $count ->
    [one] { $count } event found
   *[other] { $count } events found
}
settings-connections-calendar-added = Calendar added.
settings-connections-error-address = Address refused: a public https or webcal address is expected.
settings-connections-error-unreachable = Address unreachable. Check it, or ask your administrator whether secret addresses are turned off.
settings-connections-error-not-calendar = This address does not give an iCal calendar.
settings-connections-error-primary = Unlock your passwords (primary password), then try again.
settings-connections-gmail-add = Add my Gmail accounts
settings-connections-gmail-signed-out = Sign in to Gmail in the { $space } space, then try again
settings-connections-gmail-unreachable = Gmail is not answering right now, try again later
settings-connections-gmail-sign-in = Sign in
settings-connections-outlook-add = Add my Outlook accounts
settings-connections-outlook-none = No Outlook account found: sign in to Outlook in the { $space } space, then try again
settings-connections-outlook-perso = Outlook (personal)
settings-connections-outlook-pro = Outlook (work)
settings-connections-outlook-pro-untried = Work account: not tried yet
settings-connections-outlook-changed = Outlook has changed: these emails are from the last read.
settings-connections-remove = Remove
settings-connections-cancel = Cancel
settings-connections-save = Add
settings-connections-show-on-home = Show on the home page
settings-connections-agenda = Calendar
settings-connections-mails = Mails
settings-connections-not-on-home = Not on the home page

## Réglages › Synchronisation: reauth reasons (chrome/sync/settings.ts).

settings-sync-reauth-approve = add a device to sync
settings-sync-reauth-remove = remove a device from sync
settings-sync-reauth-confirm = confirm a device that joined with the recovery key
settings-sync-reauth-recovery = create a recovery key
settings-sync-reauth-disable = stop sync or the request to join it
settings-sync-reauth-secrets = send your passwords and your passport to sync

## Réglages › Synchronisation (ui/components/SettingsSync.svelte).

settings-section-sync = Sync
settings-sync-intro = Your Ressac data moves between your devices through a folder in your cloud (iCloud Drive, Dropbox…). That folder only holds encrypted files: the key never leaves your devices.
settings-sync-folder = Folder
settings-sync-setup-title = Set up sync
settings-sync-setup-help = First device: choose a cloud folder (iCloud, Dropbox…) where Ressac creates its vault.
settings-sync-setup-has-vault = This folder already holds a sync.
settings-sync-setup-join-instead = Join it
settings-sync-join-title = Sync with an existing Ressac
settings-sync-join-help = Choose the folder your other device syncs to.
settings-sync-no-vault = No sync here: choose the folder your other device syncs to.
settings-sync-pick = Choose a folder…
settings-sync-unreadable = This folder cannot be read: choose another one.
settings-sync-failed = That did not work: try again.
settings-sync-join = Join
settings-sync-join-device = With another device
settings-sync-join-recovery = With the recovery key
settings-sync-recover-help = Type the 24 words of your recovery key, in order. You can paste the whole list into the first field.
settings-sync-word = Word { $n }
settings-sync-bad-words = These words do not match
settings-sync-recover = Join
settings-sync-code = Code
settings-sync-code-help = On a device already synced, open Settings › Sync and type this code.
settings-sync-code-waiting = Waiting for the other device's approval…
settings-sync-code-waiting-help = Once the code is typed there, the approval comes through the synced folder: a few seconds to a few minutes depending on the tool (Syncthing, iCloud Drive…).
settings-sync-refused = Code refused or request expired, type the code again
settings-sync-state = Status
settings-sync-waiting = Waiting for the other devices…
settings-sync-update-needed = Update Ressac to keep syncing
settings-sync-passwords-primary = Passwords not synced: a Firefox primary password is set
settings-sync-experimental = Experimental
settings-sync-secrets = Passwords and passport
settings-sync-secrets-box = Sync them from this device
settings-sync-secrets-help = Unchecked, your saved passwords and your passport stay on this device: they do not go into the folder and do not arrive from the other devices. Everything else syncs.
settings-sync-pairing-needed = This device is no longer part of the sync
settings-sync-repair = Pair this device again
settings-sync-recovery = Recovery key
settings-sync-recovery-recommended = Recommended
settings-sync-recovery-offer = 24 words to keep offline, to get your data back if you lose all your devices.
settings-sync-recovery-later = Later
settings-sync-recovery-create = Create the recovery key
settings-sync-recovery-create-first = Create a recovery key
settings-sync-recovery-regenerate = Generate a new recovery key
settings-sync-recovery-has = The old words open nothing written afterwards.
settings-sync-recovery-none = No recovery key: if you lose all your devices, your synced data is lost.
settings-sync-recovery-warning = These words open everything: with them and access to the cloud folder, anyone can read all your synced data, offline, without any device noticing. Write them on paper and keep them somewhere safe. They will not be shown again.
settings-sync-recovery-noted = I wrote the words down
settings-sync-recovery-check = To check your copy, type these three words.
settings-sync-recovery-wrong = Those are not the right words: check your copy.
settings-sync-recovery-again = See the words again
settings-sync-recovery-verify = Check
settings-sync-recovery-done = Recovery key in place.
settings-sync-recovery-renew = Generate a new recovery key: the removed device may know the old one.
settings-sync-devices = Devices
settings-sync-this-device = This device
settings-sync-now = just now
settings-sync-last-active = Active { $when }
settings-sync-added-by = Added by { $name }
settings-sync-added-by-removed = a removed device
settings-sync-by-recovery = Recovery key
settings-sync-by-recovery-unconfirmed = Recovery key, not confirmed
settings-sync-confirm = Confirm
settings-sync-confirm-refused = Confirmation refused.
settings-sync-remove = Remove
settings-sync-remove-refused = This device cannot be removed right now.
settings-sync-requests = Requests to join
settings-sync-request-help = Type the code shown on that device.
settings-sync-approve = Approve
settings-sync-approve-ok = Approved: the device is finishing joining. If it shows "Code refused", type its code again.
settings-sync-approve-bad-code = This code has the wrong format: 12 characters, like XXXX-XXXX-XXXX.
settings-sync-approve-unknown = This request no longer exists: start it again on the other device.
settings-sync-disable-label = Turn off sync
settings-sync-disable-help = This device forgets its key: to resume, it must be paired again from another device. Your data stays on this device.
settings-sync-disable = Turn off
settings-sync-conflict = Conflict between removed devices: pair this device again
settings-sync-cancel-label = Cancel the request
settings-sync-cancel-help = This device stops waiting to be added: nothing has been synced yet.
