# Partagé par plusieurs écrans.

test-plural = { $count ->
    [one] { $count } onglet
   *[other] { $count } onglets
}

## The « Activer l'IA » card (AiAsleep), shown instead of an AI feature while AI is off.

ai-asleep-title = L'IA est en veille
ai-asleep-enable = Activer l'IA
ai-asleep-later = Plus tard
ai-asleep-agent = Un agent qui navigue pour vous, cherche, compare et construit des applis.
ai-asleep-apps = Des applis que l'agent construit pour vous et qui tournent sur votre { -computer }.
ai-asleep-actions = Des tâches que l'agent lance d'un mot, depuis { -key-command } ou l'accueil.
ai-asleep-widgets = Des widgets sur l'accueil, que l'IA tient à jour pour vous.
ai-asleep-workflows = Les étapes d'un widget ou d'une action, écrites avec l'agent.
ai-asleep-review = Ce que l'agent a changé dans un projet, à relire et commenter.
ai-asleep-settings = L'agent, l'IA locale et l'atelier se règlent ici une fois l'IA activée.

# A frame (widget, app home, component) whose process kept stopping: it stays empty.
frame-stopped = Cet affichage s'est arrêté plusieurs fois : il reste vide.

## Words that change with the system: PLATFORM() is macos, linux or windows (shared/platform.ts).

# « PC » s'accorde comme « Mac » (ce, le, votre), ce qu'« ordinateur » ne fait pas.
-computer = { PLATFORM() ->
    [macos] Mac
   *[other] PC
}
-computers = { PLATFORM() ->
    [macos] Mac
   *[other] PC
}
-system = { PLATFORM() ->
    [macos] macOS
    [windows] Windows
   *[other] le système
}
-file-manager = { PLATFORM() ->
    [macos] le Finder
    [windows] l'Explorateur de fichiers
   *[other] le gestionnaire de fichiers
}
-key-store = { PLATFORM() ->
    [macos] le Trousseau de votre Mac
    [windows] le Gestionnaire d'identification de Windows
   *[other] le trousseau de votre session
}
-docker-app = { PLATFORM() ->
    [macos] OrbStack
    [windows] Docker Desktop
   *[other] Docker
}
-reauth = { PLATFORM() ->
    [macos] Touch ID
    [windows] Windows Hello
   *[other] votre mot de passe de session
}
-reauth-bare = { PLATFORM() ->
    [macos] Touch ID
    [windows] Windows Hello
   *[other] mot de passe de session
}
-reauth-start = { PLATFORM() ->
    [macos] Touch ID
    [windows] Windows Hello
   *[other] Mot de passe de session
}
-key-store-name = { PLATFORM() ->
    [macos] Trousseau macOS
    [windows] Gestionnaire d'identification Windows
   *[other] trousseau de la session
}
-key-command = { PLATFORM() ->
    [macos] ⌘T
   *[other] Ctrl+T
}
-key-recent-tabs = { PLATFORM() ->
    [macos] ⌃Tab
   *[other] Ctrl+Tab
}
-key-ctrl = { PLATFORM() ->
    [macos] ⌃
   *[other] Ctrl
}
