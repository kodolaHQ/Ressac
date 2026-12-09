# Firefox-side texts: banners, import, site windows, menus.

# Import from another browser (end notification, errors).
chrome-import-count-bookmarks = { $count ->
    [one] { $shown } bookmark
   *[other] { $shown } bookmarks
}
chrome-import-count-history = { $count ->
    [one] { $shown } history page
   *[other] { $shown } history pages
}
chrome-import-count-passwords = { $count ->
    [one] { $shown } password
   *[other] { $shown } passwords
}
chrome-import-count-spaces = { $count ->
    [one] { $shown } sidebar item
   *[other] { $shown } sidebar items
}
chrome-import-count-tabs = { $count ->
    [one] { $shown } open tab
   *[other] { $shown } open tabs
}
chrome-import-type-bookmarks = bookmarks
chrome-import-type-history = history
chrome-import-type-passwords = passwords
chrome-import-type-spaces = spaces and pinned tabs
chrome-import-type-tabs = open tabs
chrome-import-partial = Import partly done
chrome-import-done = Import done
chrome-import-not-imported = Not imported: { $failed }
chrome-import-safari-denied = access denied: allow Ressac in System Settings › Privacy & Security › Full Disk Access
chrome-import-access-denied = macOS refused access: allow Ressac in System Settings › Privacy & Security › Files and Folders
chrome-import-access-cancelled = Access not granted: without it, Ressac cannot read { $name }'s data.
chrome-import-access-wrong = macOS still refuses access to { $name }'s data. Choose the suggested folder, or allow Ressac in System Settings › Privacy & Security › Files and Folders.
chrome-import-access-first = First allow access to { $name }'s data
chrome-import-keychain-denied = keychain access denied
chrome-import-profile-unreadable = { $name } profile unreadable
chrome-import-file-unreadable = file unreadable: quit { $name } and try again
chrome-import-no-zen-profile = Zen profile not found
chrome-import-no-space = no space found
chrome-import-format = { $name } format not recognized
chrome-import-keychain-test = keychain not read during tests
chrome-import-running = An import is already running
chrome-import-no-browser = That browser is not on this { -computer }
chrome-import-nothing = Nothing to import
chrome-import-no-profile = Profile not found
chrome-import-csv-pick = Choose your passwords export (CSV)
chrome-import-no-file = No file chosen
chrome-import-csv-unreadable = That file could not be read.
chrome-import-csv-invalid = That file is not a passwords export (CSV).

# A site's permission request banner.
chrome-banner = { $site } wants to { $what }
chrome-banner-link = { $text }: { $link }
chrome-banner-label = Permission request
chrome-banner-deny = Deny
chrome-banner-allow = Allow
chrome-perm-use = use { $what }
chrome-perm-media-camera = your camera
chrome-perm-media-micro = your microphone
chrome-perm-notifications = send you notifications
chrome-perm-geolocation = know your location
chrome-perm-fullscreen = go full screen
chrome-perm-clipboard-sanitized-write = write to the clipboard
chrome-perm-open-app = open a link in another application
chrome-perm-read-tab = read a tab
chrome-perm-devtools = use the developer tools
chrome-perm-widget-data = see a widget's data
chrome-perm-agent-address = open an address written by the agent
chrome-perm-other = an unknown permission
chrome-perm-screen-share = share your screen
chrome-perm-drm = play protected content (DRM)
chrome-perm-midi = use your MIDI devices

# The « Navigation » menu and the agent's search band.
chrome-menu-navigation = Navigation
chrome-menu-forget-permissions = Forget this site's permissions
chrome-search-label = Agent search
chrome-search-continue = Continue
chrome-search-stop = Stop
chrome-search-close = Close
chrome-search-stats = { $pages ->
    [one] { $pages } page read
   *[other] { $pages } pages read
} · { $duration }
chrome-duration-seconds = { $s } s
chrome-duration-minutes = { $m } min { $s }

# Start-up notifications and the confirmation before leaving a site.
chrome-session-set-aside = Ressac is starting with a fresh session. The old one is kept in { $path }
chrome-no-login-password = { PLATFORM() ->
    [macos] This Mac has no login password: Ressac cannot check that it is you. Add one in System Settings › Users & Groups, then try again.
    [windows] This computer has no sign-in password: Ressac cannot check that it is you. Add one in Settings › Accounts › Sign-in options, then try again.
   *[other] Ressac cannot check your session password (no unix_chkpwd, or an account managed outside this computer), so it refuses.
}
chrome-data-reset = Ressac is starting fresh. Its old data is kept in { $backup } (Settings › Data). Your projects haven't moved.
chrome-data-unknown-format = Ressac doesn't recognize the format of its data: it is starting fresh and keeps them in { $backup }. Your projects haven't moved.
chrome-telemetry-stop = Stop sending
chrome-telemetry-ok = OK
chrome-sync-recovery-joined = A device joined sync with the recovery key: “{ $name }”. If it isn't you, remove it, then generate a new recovery key.
chrome-sync-request-title = New device
chrome-sync-request = "{ $name }" wants to join your sync. Type the code shown on that device.
chrome-sync-request-refuse = Refuse
chrome-sync-request-close = Close
chrome-sync-request-sent = Approved. "{ $name }" gets the approval through the synced folder: a few seconds to a few minutes depending on the tool (Syncthing, iCloud Drive…). No need to type the code again; this window closes once the device has joined.
chrome-sync-request-refused-hint = If "{ $name }" shows "Code refused", type the code it shows.
chrome-sync-request-retype = Type another code
chrome-sync-spaces-title = Your spaces
chrome-sync-spaces = This device already has { $spaces ->
    [one] { $spaces } space
   *[other] { $spaces } spaces
} and { $essentials ->
    [one] { $essentials } essential
   *[other] { $essentials } essentials
}. Merge them with those from your sync, or replace them?
chrome-sync-spaces-merge = Merge
chrome-sync-spaces-replace = Replace
chrome-sync-spaces-replace-confirm = This device's spaces and essentials will be deleted, permanently. Its open tabs stay, in the first space.
chrome-sync-spaces-cancel = Cancel
chrome-sync-spaces-failed = The choice could not be applied. Try again.
chrome-sync-confirm = It's me
chrome-sync-remove = Remove
chrome-leave-title = Leave this site?
chrome-leave-text = Changes you made may not be saved.
chrome-leave-leave = Leave
chrome-leave-stay = Stay

# Design mode: where it does not work, and the capture warning of a site app.
chrome-design-unavailable = Design mode works on the agent's apps, site apps and projects connected through a Claude Code
chrome-design-unavailable-site = Design mode works in the site's pages and on its home, not on the grant card, a sign-in page or in full screen
chrome-design-capture-warning = The excerpt and the capture of this element will go to the agent.

# A site app's window: bar, grant card, home.
chrome-site-back = Back
chrome-site-forward = Forward
chrome-site-home = App home
chrome-site-reload = Reload
chrome-site-search-address = Look for the new address
chrome-site-link-blocked = Link to { $domain } blocked
chrome-site-open-tab = Open in a tab
chrome-site-enter = Enter the site
chrome-site-design = Design mode
chrome-site-design-title = Design mode ({ $shortcut })
chrome-site-design-menu = Design mode menu
chrome-site-basket = Basket
chrome-site-review = See the agent's changes
chrome-start-title = Open the app "{ $name }"?
chrome-start-url = Address
chrome-start-page = Reference page
chrome-start-warning = The agent wrote this address. An address can carry data to the site it opens: open it only if you recognize it.
chrome-start-refuse = Don't open
chrome-start-open = Open
chrome-grant-title = Allow the tweaks of "{ $name }"?
chrome-grant-domains = Domains
chrome-grant-tracked = Tracked addresses
chrome-grant-sign-in = Sign-in
chrome-grant-frames = Frames
chrome-grant-injects = Injects
chrome-grant-resume = Resumes videos where you left off
chrome-grant-warning = Its tweaks see and modify the pages of these domains. An image added to the page can still send data to another site.
chrome-grant-refuse = Open without tweaks
chrome-grant-allow = Allow

# Titles of the internal pages' tabs.
chrome-page-settings = Settings
chrome-page-release-notes = What's new
chrome-page-workflow = Workflow — { $name }
chrome-page-review = Review — { $name }

# Actions: the interface's answers when the service does not respond.
chrome-actions-no-kernel = The actions service is not responding (agent stopped?)
chrome-actions-profile-refused = That profile can't be used for a grant

# Address bar, essentials, ⌃Tab panel, the agent's pill, an app's badge, page errors.
chrome-ui-back = Back
chrome-ui-forward = Forward
chrome-ui-stop = Stop
chrome-ui-reload = Reload
chrome-ui-compact = Compact mode
chrome-ui-compact-leave = Leave compact mode
# The padlock before the host in the address bar (https), and the open one for plain http to another machine.
chrome-ui-connection-secure = Secure connection
chrome-ui-connection-insecure = Not secure
chrome-ui-address = Search or enter an address
chrome-ui-essentials = Essentials
chrome-ui-unload = Unload
chrome-ui-keep-loaded = Keep loaded (notifications)
chrome-ui-remove = Remove
chrome-ui-remove-essentials = Remove from essentials
chrome-ui-open-window = Open in a window
chrome-ui-recent-tabs = Recent tabs
chrome-ui-page-error = Couldn't open this page.
chrome-ui-page-crashed = This page crashed.
chrome-ui-unmute = Unmute the tab
chrome-ui-mute = Mute the tab
chrome-ui-access = The agent's access to this tab
chrome-ui-widget-unreadable = Unreadable widget: { $reason }
chrome-ui-loading = Loading…
chrome-ui-widget-preview = Preview: data not kept in this run
chrome-badge-basket = Basket ({ $count })
chrome-pill-open = See the agent's tab
chrome-pill-grow = Enlarge
chrome-pill-reduce = Reduce
chrome-pill-hide = Hide

# The vim mode in pages.
chrome-vim-paused = { PLATFORM() ->
    [macos] vim paused · ⇧Esc to resume
   *[other] vim paused · Shift+Esc to resume
}
chrome-host-stopped = The agent kernel stopped.
chrome-display-denied = Display refused: it contains &lt;link&gt;, &lt;meta http-equiv&gt; or speculation rules, which would send data out. See guides/widgets.md.

# Touch ID after a masking card's « Yes »: macOS shows it as « Ressac is trying to … »; Linux as « Ressac wants to … » (chrome-reauth-password).
chrome-reauth-password = Ressac wants to { $reason }. Enter your session password to allow it.
chrome-reauth-password-wrong = Wrong password. Ressac wants to { $reason }: enter your session password.
chrome-mask-reauth-reveal = show { $name } to the agent
chrome-mask-reauth-fill = fill { $name } on { $where }
chrome-mask-reauth-devtools = unlock the developer tools on { $site }
chrome-mask-reauth-lift = lift the workshop lock
chrome-mask-fill-kind = Fill { $name } on { $site }?
chrome-mask-fill-rows = Fill { $n } fields on { $site } from your passport?
chrome-mask-fill-rows-plain = Fill { $n ->
    [one] this field
   *[other] { $n } fields
} on { $site }?
chrome-mask-fill-row = { $field }: { $name }
chrome-mask-fill-remember = Remember { $site } for { $name }
chrome-mask-fill-remember-failed = The site could not be remembered.
chrome-mask-fill-other-profile = This comes from your “{ $profile }” passport, not this tab's.
chrome-mask-fill-no-passport = This tab has no passport: it is the agent's tab or a site app. Fill this field yourself, or open the page in one of your spaces.
chrome-mask-fill-missing =
    Your passport has no { $kind ->
        [prenoms] first name
        [nom_famille] last name
        [nom_complet] name
        [naissance] date of birth
        [adresse] address
        [adresse_voie] street
        [code_postal] postcode
        [ville] city
        [tel] phone number
        [email] email
        [iban] IBAN
        [secu] social security number
        [piece] ID document number
        [plaque] number plate
       *[other] such data
    }.

## « Cacher pour l'agent » (chrome/window/hide-layer.ts, ui/HideApp.svelte)

chrome-hide = Hide from the agent
chrome-hide-question = Hide “{ $text }” from the agent?
chrome-hide-type = Type
chrome-hide-given = First name(s)
chrome-hide-family = Last name
chrome-hide-site = On { $site } and your other sources
chrome-hide-cancel = Cancel
chrome-hide-confirm = Hide
chrome-hide-reauth = hide some data from the agent
chrome-hide-ending-next = Hidden from the next conversation
chrome-hide-ending-agentReached = Added to your passport. This site, opened by the agent, is not kept.
chrome-hide-ending-notHere = Added to your passport, but not hidden on this page.
chrome-hide-ending-agentReached-known = This site, opened by the agent, is not kept.
chrome-hide-ending-notHere-known = Not hidden on this page.
chrome-hide-toast = Hidden from the agent
chrome-hide-toast-undo = Undo
chrome-hide-toast-already = Already in your passport.
chrome-hide-read-before = The agent may have already read this page.
chrome-hide-error-long = This text is too long for the passport.
chrome-hide-error-write = The passport could not be saved.
chrome-hide-error-unreadable = Your passport cannot be read: open Settings › Passport.
chrome-hide-error-full = Your passport is full.
chrome-hide-error-invalid = This text does not fit this type: choose another one.
chrome-hide-legend-text = Masked text: the agent reads a label instead
chrome-hide-legend-field = Masked field: the agent never reads its value in clear

## Passport suggestions on a sent form (chrome/passport/form-capture.ts)

chrome-passport-suggest = Add to your passport?
chrome-passport-suggest-value = { $kind }: { $value }
chrome-passport-suggest-remember = Remember { $site }
chrome-passport-suggest-mute = Stop offering
chrome-passport-suggest-mute-site = On this site
chrome-passport-suggest-mute-all = Anywhere
chrome-passport-suggest-no = No
chrome-passport-suggest-add = Add
chrome-passport-suggest-close = Close
