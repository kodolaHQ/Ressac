# The Settings page.

settings-title = Réglages
settings-nav-label = Sections des réglages
settings-section-general = Général
settings-section-agent = Agent
settings-tier-group = Niveau d'usage
settings-ai-switch = IA
settings-ai-switch-note = L'agent en mode Navigateur, le passeport, les widgets et la recherche par le sens. Éteinte, Ressac ne lance ni son atelier ni ses modèles.
settings-lab-switch = Labo (expérimental)
settings-lab-switch-note = L'Atelier, les workflows et les veilles, les actions, les applis, le mode design et le MCP externe. Demande l'IA. L'éteindre arrête ce qui tourne, sans rien effacer.
settings-agent-view = Affichage de l'agent
settings-agent-view-chat = Discussion
settings-agent-view-terminal = Terminal
settings-agent-view-help = Le terminal reste à portée dans chaque discussion : Mode avancé.
settings-lab-off = Cette fonction fait partie du labo : Réglages › Agent › Niveau d'usage.
lab-card-title = Activer le labo ?
lab-card-intro = Le labo ouvre les fonctions expérimentales de Ressac. Elles vont plus loin que l'IA, et leurs protections ont des limites connues :
lab-card-atelier = L'Atelier donne un terminal à l'agent : il lance des commandes et lit l'espace de travail sans masquage.
lab-card-code = Les workflows, les veilles et les actions font tourner du code écrit par l'agent, que les règles de sortie ne relisent pas.
lab-card-apps = Les applis de site tournent avec vos comptes ; le mode design et le MCP externe laissent un autre programme parler à Ressac.
lab-card-devtools = run_js et les outils de développement agissent dans une page sans demander pour chaque envoi.
lab-card-more = La liste complète est dans docs/security/limits.md, à la rubrique Labo.
lab-card-cancel = Annuler
lab-card-accept = J'ai compris, activer
settings-section-ai = IA locale
settings-section-workshop = Atelier
settings-section-data = Données
settings-section-privacy = Confidentialité
settings-section-shortcuts = Raccourcis
settings-section-about = À propos
settings-mask-title = Masquage
settings-mask-promise = Vos mots de passe restent dans Ressac.
settings-mask-promise-mine = Sur vos sites à vous, l'agent voit des étiquettes à la place de vos codes, numéros (IBAN, carte, sécurité sociale, identité…), téléphones, e-mails et de tout ce que vous avez mis dans votre passeport, comme votre nom ou votre adresse. Vos sites à vous, ce sont les sites sensibles et ceux de votre passeport quand vous les ouvrez vous-même, votre historique et vos mémoires.
settings-mask-promise-web = Partout ailleurs, y compris sur les pages que l'agent ouvre lui-même, seuls les codes, IBAN, cartes, numéros d'identité et de sécurité sociale sont masqués.
settings-mask-promise-never = Jamais masqués : un prénom seul, une donnée écrite d'une façon inhabituelle, et ce que vous tapez dans le terminal.
settings-mask-limits = Ce que vous tapez dans le terminal de l'agent, l'agent le voit. Quand Ressac remplit une valeur sur un site, ce site peut la lire, comme si vous l'aviez tapée vous-même. Si un message cite plusieurs noms ou adresses, l'agent peut deviner lequel est le vôtre : c'est celui qu'il voit masqué.
settings-group-extensions = Extensions
settings-quarantine-extensions-label = Extensions hors des sites sensibles
settings-quarantine-extensions-help = Vos extensions ne tournent pas sur vos banques, messageries et autres sites sensibles. Pour en autoriser une : Gérer les extensions › « … » sur l'extension › « Gérer » › « Exécuter sur les sites avec restrictions » › « Autoriser ».
settings-group-permissions = Permissions
settings-permissions-search = Rechercher un site
settings-permissions-no-match = Aucun site ne correspond.
settings-danger = Zone sensible

settings-checking = Vérification…
settings-error = Erreur : { $error }
settings-agent-silent = L'agent ne répond pas
settings-agent-silent-sentence = L'agent ne répond pas.

settings-agent-logged-in-account = Connecté ({ $account })
settings-agent-logged-in = Connecté
settings-agent-logged-out = Non connecté
settings-agent-docker-absent = Docker n'est pas lancé : voir Atelier.
settings-agent-no-container = L'atelier de l'agent n'est pas démarré : voir Atelier.
settings-agent-not-downloaded = Pas encore téléchargé : il le sera à la première connexion ou ouverture de l'agent.
settings-agent-device-code = Ouvrez la page de connexion et saisissez le code
settings-agent-device-waiting = En attente de la connexion…
settings-agent-device-interrupted = la connexion par code s'est interrompue, recommencez
settings-agent-panel-login = Claude Code vous demande de vous connecter dans le panneau de l'agent ; sinon, tapez /login.
settings-agent-codex-login = Connexion avec votre abonnement ChatGPT : un code à saisir sur le site d'OpenAI.
settings-agent-open-chats = Les conversations déjà ouvertes continuent jusqu'à leur relance.
settings-agent-device-open = Copier le code et ouvrir la page de connexion
settings-agent-login = Se connecter
settings-agent-logout = Se déconnecter
settings-agent-account = Compte
settings-lock-title = Verrou de l'atelier
settings-quarantine-title = Quarantaine
settings-quarantine-help = En quarantaine : l'agent ne les voit plus, vous les lisez dans { -file-manager }.
settings-quarantine-restore = Rendre à l'atelier

settings-ai-intro = Une petite IA tourne sur votre { -computer }, en plus de l'agent : elle retrouve vos pages par leur sens pour { -key-command } Demander. Elle est gratuite et rien de ce qu'elle lit ne quitte votre machine. Elle utilise un modèle, que Ressac télécharge et fait tourner lui-même.
settings-starting = Démarrage…
settings-ai-model-failed = Téléchargement échoué : { $reason }. Nouvel essai au prochain lancement.
settings-ai-search-model = Modèle de recherche
settings-ai-search-detail = EmbeddingGemma (Google), 334 Mo : retrouve les pages de votre historique pour { -key-command } Demander.
settings-ai-writer = Rédaction
settings-ai-writer-none = Aucun compte connecté
settings-ai-writer-workshop-stopped = L'atelier n'est pas démarré
settings-ai-writer-connect = Connecter un compte
settings-ai-writer-via-subscription = { $agent } (abonnement)
settings-ai-writer-via-api = { $agent } (clé d'API)
settings-ai-writer-via-ollama = { $agent } (Ollama)
settings-ai-writer-via-own = Votre modèle ({ $model })
settings-ai-writer-own = Votre modèle
settings-ai-writer-auto = Automatique
settings-ai-writer-unavailable = { $writer } indisponible, Automatique utilisé
settings-ai-writer-silent-local = { $writer } ne répond pas, { $fallback } utilisé à sa place
settings-ai-writer-silent-none = { $writer } ne répond pas : la rédaction échoue, rien n'est envoyé à un modèle en ligne à sa place
settings-ai-writer-model = Modèle de rédaction
settings-ai-writer-model-help = Le modèle de Votre modèle qui rédige. Un petit modèle répond plus vite ; celui de l'agent ne change pas.
settings-ai-writer-model-same = { $model ->
    [none] Le même que l'agent
   *[other] Le même que l'agent ({ $model })
}
settings-ai-writer-model-unlisted = { $name } (absent de la liste)
settings-ai-writer-model-gone = { $name } n'est plus proposé : la rédaction échouera. Choisissez un autre modèle.
settings-ai-writer-help = L'IA qui trie et résume pour vos widgets et vos veilles.

settings-pill-installed = installé
settings-pill-absent = absent
settings-pull-download = Télécharger
settings-pull-progress-unknown = Téléchargement…
settings-pull-progress = Téléchargement { $percent } %

settings-workshop-name = Atelier de l'agent
settings-workshop-started = Démarré
settings-workshop-stopped = Arrêté
settings-workshop-absent = Atelier pas encore créé : il se construit à la première ouverture de l'agent.
settings-workshop-docker-absent = { PLATFORM() ->
    [macos] Docker (OrbStack)
   *[other] { -docker-app }
} n'est pas lancé ou pas installé.
settings-workshop-restarting = Redémarrage…
settings-workshop-rebuilding = Reconstruction… (quelques minutes)
settings-workshop-confirm-restart = Les agents et les applis en cours s'arrêtent, puis les agents se relancent.
settings-workshop-confirm-rebuild = La reconstruction réinstalle Claude Code et Codex et prend quelques minutes. Les agents et les applis en cours s'arrêtent ; vos projets et les connexions de Claude et de Codex restent.
settings-workshop-machine-running = Démarrée
settings-workshop-machine-stopped = En veille, elle démarre quand l'agent en a besoin
settings-workshop-machine-starting = Démarrage…
settings-workshop-machine-absent = Pas encore téléchargée
settings-workshop-machine-removed = Supprimée. Elle ne revient que si vous l'installez (environ 275 Mo).
settings-workshop-machine-install = Installer la machine
settings-workshop-machine-downloading = Téléchargement de l'atelier : { $percent } %
settings-workshop-machine-downloading-unknown = Téléchargement de l'atelier…
settings-workshop-machine-error = En panne
settings-workshop-machine-usage = { $memory } Go de mémoire · { $disk } Go sur le disque
settings-workshop-machine-usage-disk = { $disk } Go sur le disque
settings-workshop-machine-retry = Réessayer
settings-workshop-machine-waiting = Prête : elle prendra le relais quand l'agent n'aura plus de session ouverte.
settings-workshop-machine-switch = Passer maintenant
settings-workshop-machine-confirm-switch = Les sessions d'agent ouvertes s'arrêtent.
settings-workshop-machine-idle-label = Arrêter la machine après
settings-workshop-machine-idle-option = { $minutes ->
    [5] 5 min d'inactivité
    [60] 1 h
   *[other] { $minutes } min
}
settings-workshop-machine-idle-help = Plus la machine reste allumée, plus l'agent répond vite, mais elle garde la mémoire qu'elle a prise jusqu'à son arrêt.
settings-workshop-machine-remove = Supprimer la machine
settings-workshop-machine-label = Machine
settings-workshop-machine-remove-help = Libère sa place sur le disque. Vos connexions Claude et Codex sont gardées.
settings-workshop-machine-confirm-remove = Les agents et les applis en cours s'arrêtent. Vos connexions Claude et Codex sont gardées. Elle ne sera téléchargée de nouveau (environ 275 Mo) que si vous cliquez sur « Installer la machine ».
settings-workshop-hyperv-enable = Activer l'Atelier
settings-workshop-hyperv-label = Hyper-V
settings-workshop-hyperv-disable = Désactiver l'Atelier
settings-workshop-hyperv-disable-help = Retire aussi les droits Hyper-V donnés à votre compte.
settings-workshop-hyperv-confirm-disable = Les agents et les applis en cours s'arrêtent et la machine est supprimée. Vos connexions Claude et Codex sont gardées. Windows vous demandera l'autorisation.
settings-workshop-machine-force-remove = Supprimer quand même
settings-workshop-machine-confirm-force-remove = La machine ne démarre plus, ses connexions Claude et Codex ne peuvent pas être sauvées. La supprimer quand même ? Il faudra vous reconnecter.
settings-docker-start = Démarrer { $app }
settings-docker-install = Installer { -docker-app }
settings-restart = Redémarrer
settings-rebuild = Reconstruire
settings-cancel = Annuler

settings-telemetry-label = Envoyer les erreurs
settings-crash-reports-label = Joindre les rapports de plantage de Firefox
settings-crash-reports-help = Désactivé par défaut. Un rapport de plantage contient un extrait de la mémoire de Ressac au moment du plantage : il peut contenir des morceaux des pages ouvertes. Il demande aussi l'envoi des erreurs.
settings-telemetry-unavailable = Cette version n'envoie rien.

settings-language-label = Langue
settings-language-system-named = { PLATFORM() ->
    [macos] Langue du Mac ({ $name })
   *[other] Langue du système ({ $name })
}
settings-language-system = { PLATFORM() ->
    [macos] Langue du Mac
   *[other] Langue du système
}
settings-language-agent-note = L'agent parlera { $language } à sa prochaine session.
settings-engine-label = Moteur de recherche
settings-engine-help = L'agent cherche aussi avec ce moteur. Un moteur qui demande un compte peut le gêner.
settings-engine-other = Autre…
settings-engine-custom-label = Adresse de recherche
settings-hints-label = Astuces
settings-hints-help = Des conseils sur la page d'accueil et à la première ouverture de l'agent, du mode design et des actions.
settings-start-home-label = Ouvrir sur la page d'accueil
settings-start-home-help = Au lancement, chaque fenêtre montre la page d'accueil plutôt que le dernier onglet vu. Les onglets restent ouverts.
settings-default-browser-label = Navigateur par défaut
settings-default-browser-help = Les liens des autres applications s'ouvrent dans Ressac.
settings-default-browser-is = Par défaut
settings-default-browser-set = Définir par défaut
settings-aura-motion-label = Aura animée
settings-aura-motion-help = L'aura bouge lentement derrière les pages de Ressac. Coupée, elle reste figée partout.
settings-save-memory-label = Économiser la mémoire
settings-save-memory-help = Les essentiels se chargent au premier clic et peuvent être déchargés quand la mémoire manque, sauf ceux de messagerie et d'agenda autorisés à notifier, gardés chargés pour leurs notifications (à changer dans leur menu) ; les widgets et l'index de recherche attendent que la mémoire soit calme ; l'aura reste figée sauf si vous l'avez choisie. Le chargement des essentiels au lancement change au prochain démarrage. Jusqu'à 2 Go de moins au lancement. Activé par défaut sur les { -computers } de 8 Go.
settings-spellcheck-label = Correction orthographique
settings-spellcheck-help = Vérifie l'orthographe dans les champs de texte (Gmail, formulaires…).
settings-appearance-label = Apparence
settings-appearance-system = { PLATFORM() ->
    [macos] Comme le Mac
   *[other] Comme le système
}
settings-appearance-light = Claire
settings-appearance-dark = Sombre
settings-sidebar-label = Barre de navigation
settings-sidebar-left = À gauche
settings-sidebar-right = À droite

settings-about-version = Version
settings-about-update = Mise à jour
settings-about-release-notes = Nouveautés
settings-about-replay-welcome = Revoir l'accueil
settings-about-advanced = Réglages avancés du navigateur
settings-about-update-check = Rechercher une mise à jour
settings-about-update-restart = Redémarrer maintenant
settings-about-update-download = Télécharger la dernière version
settings-credits = Crédits
settings-credits-built-on-before = Ressac est construit sur
settings-credits-built-on-after = de Mozilla et partage sa licence, la MPL 2.0.
settings-credits-licenses-before = Il embarque Node.js, node-pty et llama.cpp (licence MIT) et les polices Geist et Funnel Display (licence OFL). L'IA locale passe par llama.cpp avec le modèle EmbeddingGemma de Google (Gemma Terms of Use), téléchargé à la demande. Les agents utilisent Claude Code ou Codex avec votre propre compte. Les licences complètes sont dans l'application, dossier
settings-agent-domains = Domaines autorisés pour l'agent
settings-agent-domains-help = Un domaine par ligne (`*.exemple.com` pour ses sous-domaines). L'agent joint aussi Claude, OpenAI, npm, PyPI et GitHub.
settings-agent-domains-ignored = Ignoré : { $line }
settings-agent-sites-title = Sites où l'agent est connecté
settings-agent-sites-help = Les sites que vous avez ouverts quand l'agent vous a passé la main, par exemple pour vous connecter. Votre session y reste ouverte dans le profil de l'agent, qui peut s'en servir dans ses recherches.
settings-agent-sites-logout = Se déconnecter
settings-data-reset-label = Réinitialiser Ressac
settings-data-reset-help = Range vos données dans une sauvegarde et repart à zéro. Vos passeports sont gardés : pour en supprimer un, allez dans Réglages › Passeport.

## Réglages › Passeport (design § 9.5).

settings-section-passport = Passeport
settings-passport-no-space = Sans espace
settings-passport-profiles = Profil de connexion
settings-passport-intro = Ce que vous mettez ici est caché à l'agent dans toutes vos sources, même ce qui n'a pas de forme reconnaissable, comme votre nom ou votre adresse. L'agent ne voit qu'une étiquette, par exemple { $label }, et Ressac remplit la vraie valeur lui-même, après votre accord.
settings-passport-locked-title = Passeport « { $profile } » verrouillé
settings-passport-locked-text = { PLATFORM() ->
    [macos] Il est chiffré sur ce Mac et sa clé est dans le trousseau de macOS.
   *[other] Il est chiffré sur ce { -computer } et sa clé est dans { -key-store }.
} Verrouillé, il masque quand même : { -reauth } protège seulement l'accès à vos valeurs.
settings-passport-empty-title = Passeport « { $profile } » vide
settings-passport-unlock = Déverrouiller avec { -reauth }
settings-passport-touchid = ouvrir votre passeport « { $profile } »
settings-passport-caption = Vos mots de passe n'y sont pas : ils restent dans le gestionnaire de mots de passe de Ressac.
settings-passport-unlocked = Déverrouillé · se reverrouille dans { $minutes }:{ $seconds }
settings-passport-lock = Verrouiller
settings-passport-add = Ajouter une donnée
settings-passport-group-identite = Identité
settings-passport-group-contact = Coordonnées
settings-passport-group-banque = Banque
settings-passport-group-documents = Documents
settings-passport-group-autre = Autres
settings-passport-field-nom = Votre nom
settings-passport-field-naissance = Date de naissance
settings-passport-field-proche = Nom d'un proche
settings-passport-field-adresse = Adresse postale
settings-passport-field-tel = Téléphone
settings-passport-field-email = E-mail
settings-passport-field-iban = IBAN
settings-passport-field-piece = N° de pièce d'identité
settings-passport-field-secu = N° de sécurité sociale
settings-passport-field-plaque = Plaque d'immatriculation
settings-passport-field-libre = Autre donnée
settings-passport-origins = Remplissable sur : { $sites }
settings-passport-no-origin = Aucun site : chaque remplissage demande { -reauth }
settings-passport-agent-sees = L'agent voit { $label }
settings-passport-also = · aussi « { $variants } »
settings-passport-show = Voir
settings-passport-hide = Masquer
settings-passport-edit = Modifier « { $field } »
settings-passport-footer = Avec la synchronisation, il passe à vos appareils liés, chiffré de bout en bout puis rechiffré sur chacun (profils des espaces publics seulement). L'agent n'a aucun outil pour lister ce passeport : il ne voit que les étiquettes des valeurs qu'il croise.
settings-passport-welcome = Votre passeport est vide. Commencez par votre nom et votre adresse : Ressac ne sait pas les reconnaître seul.
settings-passport-add-name = Ajouter mon nom
settings-passport-add-address = Ajouter mon adresse
settings-passport-add-other = Ajouter une autre donnée
settings-passport-editor-add = Ajouter une donnée
settings-passport-editor-edit = Modifier « { $field } »
settings-passport-type = Type
settings-passport-value = Valeur
settings-passport-given = Prénom(s)
settings-passport-family = Nom
settings-passport-variants = Autres écritures
settings-passport-variants-help = Ressac les cache aussi : une abréviation, un nom d'usage, une ancienne adresse.
settings-passport-variants-example = ex. C. Fontaine, puis Entrée
settings-passport-origins-label = Remplissable sur
settings-passport-origins-help = Sur ces sites, Ressac peut la remplir après votre accord. Ailleurs, { -reauth } est demandé en plus.
settings-passport-origins-example = ex. impots.gouv.fr, puis Entrée
settings-passport-chip-remove = Retirer « { $value } »
settings-passport-preview = L'agent verra : { $label }
settings-passport-delete = Supprimer
settings-passport-cancel = Annuler
settings-passport-save = Enregistrer
settings-passport-keep = Garder
settings-passport-ok-iban = IBAN valide (clé de contrôle correcte)
settings-passport-ok-secu = Numéro valide (clé correcte)
settings-passport-problem-iban-short = IBAN incomplet
settings-passport-problem-iban-key = La clé de contrôle ne correspond pas : vérifiez l'IBAN.
settings-passport-problem-secu-short = 15 chiffres, clé comprise
settings-passport-problem-secu-key = La clé ne correspond pas.
settings-passport-problem-tel = 10 chiffres, ou +33 …
settings-passport-problem-email = Adresse incomplète
settings-passport-problem-plate = Format AB-123-CD
settings-passport-problem-date = Une date passée, s'il vous plaît.
settings-passport-problem-name = Indiquez un prénom et un nom.
settings-passport-problem-address = Indiquez au moins un numéro et une rue.
settings-passport-problem-piece = De 6 à 20 lettres ou chiffres.
settings-passport-problem-too-short = Trop court pour être reconnu sans erreur : au moins 4 lettres ou chiffres, dont une lettre.
settings-passport-problem-too-short-digits = Trop court pour être reconnu sans erreur : au moins 6 chiffres.
settings-passport-problem-duplicate = Cette donnée est déjà dans votre passeport.
settings-passport-problem-origin = Ce site n'a pas l'air d'une adresse valide.
settings-passport-problem-full = Ce passeport est plein : 200 données au plus.
settings-passport-problem-variants-full = 10 écritures au plus.
settings-passport-problem-origins-full = 20 sites au plus.
settings-passport-problem-long = Trop long : { $max } caractères au plus.
settings-passport-problem-malformed = Cette donnée est mal formée : annulez, puis recommencez.
settings-passport-warning-email-domain = Le domaine reste visible pour l'agent, sauf si vous l'ajoutez aussi.
settings-passport-warning-one-word = Ce mot sera caché partout dans vos sources, même quand il ne parle pas de vous.
settings-passport-delete-confirm = Supprimer « { $field } » ? L'agent pourra de nouveau lire cette valeur là où elle s'affiche, sauf si elle a une forme reconnue (IBAN, téléphone…).
settings-passport-saved = Enregistré.
settings-passport-uncovered = { $n } conversation(s) de l'agent ouverte(s) ont pu lire cette donnée en clair avant son ajout : elles sont marquées « non couverte ». Pour être couvert, commencez une nouvelle conversation.
settings-passport-save-failed = L'enregistrement a échoué. Vos modifications sont encore là : réessayez.
settings-passport-save-invalid = Ressac a refusé cette donnée : vérifiez-la, puis réessayez.
settings-passport-dropped = { $n } donnée(s) n'ont pas pu être lues.
settings-passport-stale = Ce passeport a changé dans une autre fenêtre : rouvrez-le.
settings-passport-discarded = Verrouillé : vos modifications non enregistrées ont été abandonnées.
settings-passport-newer = Ce passeport a été enregistré par une version plus récente de Ressac. Mettez Ressac à jour pour le modifier.
settings-passport-unreadable = Ce passeport ne peut plus être déchiffré : sa clé n'est plus dans { -key-store }, ou elle a changé. Si vous restaurez le trousseau d'origine, il redeviendra lisible au prochain lancement.
settings-passport-kept = Ce passeport n'appartient plus à aucun espace. Il masque toujours ses données.
settings-passport-move = Déplacer vers…
settings-passport-remove = Supprimer ce passeport
settings-passport-remove-confirm =
    { $n ->
        [1] Supprimer ce passeport et sa donnée ? L'agent pourra de nouveau la lire là où elle s'affiche.
       *[other] Supprimer ce passeport et ses { $n } données ? L'agent pourra de nouveau les lire là où elles s'affichent.
    }
settings-passport-remove-confirm-unread = Supprimer ce passeport illisible ? Il sera effacé de ce { -computer } : restaurer le trousseau ne le rendra plus lisible.
settings-passport-touchid-delete = supprimer votre passeport
settings-passport-touchid-move = déplacer votre passeport
settings-passport-touchid-restart = recréer votre passeport
settings-passport-restart = Recommencer un passeport vide
settings-passport-restart-confirm = L'ancien fichier sera gardé à côté, mais Ressac ne pourra plus le lire. Recommencer ?
settings-passport-restart-failed = Le passeport n'a pas pu être recréé : l'ancien fichier est toujours là. Réessayez.
settings-passport-removed = Passeport supprimé.
settings-passport-remove-failed = La suppression a échoué : le passeport est toujours sur ce { -computer }. Réessayez.
settings-passport-moved = Passeport déplacé.
settings-passport-move-failed = Le déplacement a échoué : rien n'a changé. Réessayez.
settings-passport-move-full = Le passeport de destination serait plein : 200 données au plus.
settings-passport-move-copied = Les données ont été copiées, mais ce passeport n'a pas pu être supprimé : réessayez.
settings-passport-move-unread = Ce passeport contient des données illisibles : supprimez-le ou gardez-le.

## Réglages › Mots de passe: Firefox's saved logins.

settings-section-passwords = Mots de passe
settings-passwords-touchid = gérer vos mots de passe
settings-passwords-shared = Vos mots de passe sont communs à tous vos espaces.
settings-passwords-unlock = Déverrouiller
settings-passwords-lock = Verrouiller
settings-passwords-add = Ajouter
settings-passwords-add-title = Ajouter un mot de passe
settings-passwords-search = Rechercher un site ou un identifiant
settings-passwords-site = Site
settings-passwords-username = Identifiant
settings-passwords-password = Mot de passe
settings-passwords-no-username = Sans identifiant
settings-passwords-show = Afficher
settings-passwords-hide = Masquer
settings-passwords-copy = Copier
settings-passwords-copy-username = Copier l'identifiant
settings-passwords-copied = Copié.
settings-passwords-edit = Modifier
settings-passwords-delete = Supprimer
settings-passwords-delete-confirm = Supprimer le mot de passe de { $username } pour { $site } ?
settings-passwords-delete-confirm-anonymous = Supprimer le mot de passe pour { $site } ?
settings-passwords-keep = Garder
settings-passwords-save = Enregistrer
settings-passwords-cancel = Annuler
settings-passwords-empty = Aucun mot de passe enregistré.
settings-passwords-empty-import = Vous pouvez importer ceux d'un autre navigateur dans Réglages › Données.
settings-passwords-go-import = Aller à Données
settings-passwords-no-match = Aucun mot de passe ne correspond.
settings-passwords-refused = { -reauth-start } refusé : rien n'a changé.
settings-passwords-primary = Un mot de passe principal Firefox protège ce profil : Ressac ne peut pas gérer vos mots de passe.
settings-passwords-error-locked = Le déverrouillage a expiré : recommencez.
settings-passwords-error-origin = Entrez l'adresse d'un site web, par exemple https://exemple.fr.
settings-passwords-error-password = Le mot de passe ne peut pas être vide.
settings-passwords-error-duplicate = Un mot de passe existe déjà pour cet identifiant sur ce site.
settings-passwords-error-missing = Ce mot de passe n'existe plus.
settings-passwords-error-write = L'enregistrement a échoué : rien n'a changé. Réessayez.
settings-passport-touchid-import = ajouter des adresses à votre passeport
settings-passport-import-open = Importer depuis…
settings-passport-import-pick = Importer les adresses de :
settings-passport-import-profile = Dans le passeport :
settings-passport-import-none = Aucune adresse enregistrée dans { $name }.
settings-passport-import-intro = Cochez ce que vous gardez : { $name } a enregistré ces adresses.
settings-passport-import-me = Moi
settings-passport-import-other = Un proche
settings-passport-import-as = Pour cette ligne
settings-passport-import-incomplete = { $n ->
    [one] 1 adresse incomplète ignorée
   *[other] { $n } adresses incomplètes ignorées
  }
settings-passport-import-erase = Les effacer de Firefox
settings-passport-import-later = Plus tard
settings-passport-import-add = Ajouter
settings-passport-import-done = { $n ->
    [one] 1 donnée ajoutée à votre passeport.
   *[other] { $n } données ajoutées à votre passeport.
  } Votre nom et votre adresse seront masqués pour l'agent dans vos mails et vos comptes.
settings-passport-import-full = { $n ->
    [one] 1 donnée non ajoutée : le passeport est plein.
   *[other] { $n } données non ajoutées : le passeport est plein.
  }
settings-passport-import-invalid = { $n ->
    [one] 1 donnée non ajoutée.
   *[other] { $n } données non ajoutées.
  }
settings-passport-import-error = L'ajout a échoué : rien n'a changé. Réessayez.
settings-passport-import-cancelled = Ajout annulé : rien n'a changé.
settings-passport-import-close = Fermer
settings-passport-import-nothing = Tout était déjà dans votre passeport.
settings-passport-suggest-label = Proposer d'ajouter vos adresses quand vous remplissez un formulaire
settings-passport-suggest-help = Quand vous tapez une adresse dans un formulaire, une barre propose de l'ajouter à votre passeport ({ -reauth-bare } demandé). Désactivé, Ressac ne vous propose rien.
settings-passport-muted-label = Sites où ne plus proposer
settings-passport-unmute = Retirer { $site }

## Réglages › Agent › Votre modèle

own-title = Votre modèle
own-help = Un agent de Ressac qui utilise le modèle de votre choix. Il cherche, ouvre et lit des pages, sans cliquer. Avec un modèle en ligne (cloud d'Ollama, API distante), il remplit aussi les formulaires, avec les mêmes cartes que Claude.
own-kind-ollama = Ollama sur ce { -computer }
own-kind-api = API compatible OpenAI
own-ollama-url = Adresse d'Ollama
own-api-url = Adresse de l'API (se termine souvent par /v1)
own-api-key = Clé d'API (facultative)
own-api-key-saved = Clé enregistrée dans { -key-store }
own-api-key-delete = Supprimer la clé
own-model = Modèle
own-model-typed = Ou saisissez son nom
own-none = Choisissez un modèle pour le proposer dans les discussions.
own-on-mac = Ce que le modèle lit et écrit reste sur votre { -computer } ; les recherches et les pages ouvertes passent par le web comme toute navigation.
own-off-mac = Ce modèle n'est pas sur votre { -computer } : ce que l'agent lit et ce que vous lui écrivez sont envoyés à { $host }. Les données de votre passeport restent masquées.
own-check = Vérifier
own-check-ok = Connexion réussie avec { $model }.

# Réglages › Connexions
settings-section-connections = Connexions
settings-connections-intro = Vos agendas et vos mails Gmail et Outlook, sur l'accueil de chaque espace. Ressac les lit lui-même ; l'agent ne les voit pas.
settings-connections-calendar-add = Ajouter un agenda
settings-connections-calendar-name = Nom (facultatif)
settings-connections-calendar-address = Adresse iCal secrète
settings-connections-calendar-help = Où la trouver ?
settings-connections-help-google = Google : Paramètres › votre agenda › Intégrer l'agenda › Adresse secrète au format iCal
settings-connections-help-outlook = Outlook : Paramètres › Calendrier › Calendriers partagés › Publier un calendrier › ICS
settings-connections-help-icloud = iCloud : Calendrier › partager › Calendrier public
settings-connections-calendar-found = { $count ->
    [one] { $count } événement trouvé
   *[other] { $count } événements trouvés
}
settings-connections-calendar-added = Agenda ajouté.
settings-connections-error-address = Adresse refusée : une adresse https ou webcal publique est attendue.
settings-connections-error-unreachable = Adresse injoignable. Vérifiez-la, ou demandez à votre administrateur si l'adresse secrète est désactivée.
settings-connections-error-not-calendar = Cette adresse ne donne pas un agenda iCal.
settings-connections-error-primary = Déverrouillez vos mots de passe (mot de passe principal) puis réessayez.
settings-connections-gmail-add = Ajouter mes comptes Gmail
settings-connections-gmail-signed-out = Connectez-vous à Gmail dans l'espace { $space }, puis réessayez
settings-connections-gmail-unreachable = Gmail ne répond pas pour l'instant, réessayez plus tard
settings-connections-gmail-sign-in = Se connecter
settings-connections-outlook-add = Ajouter mes comptes Outlook
settings-connections-outlook-none = Aucun compte Outlook trouvé : connectez-vous à Outlook dans l'espace { $space }, puis réessayez
settings-connections-outlook-perso = Outlook (perso)
settings-connections-outlook-pro = Outlook (pro)
settings-connections-outlook-pro-untried = Compte pro : pas encore essayé
settings-connections-outlook-changed = Outlook a changé : ces mails datent de la dernière lecture.
settings-connections-remove = Retirer
settings-connections-cancel = Annuler
settings-connections-save = Ajouter
settings-connections-show-on-home = Afficher sur l'accueil
settings-connections-agenda = Agenda
settings-connections-mails = Mails
settings-connections-not-on-home = Pas sur l'accueil

## Réglages › Synchronisation: reauth reasons (chrome/sync/settings.ts).

settings-sync-reauth-approve = ajouter un appareil à la synchronisation
settings-sync-reauth-remove = retirer un appareil de la synchronisation
settings-sync-reauth-confirm = confirmer un appareil entré avec la clé de secours
settings-sync-reauth-recovery = créer une clé de secours
settings-sync-reauth-disable = arrêter la synchronisation ou la demande pour la rejoindre
settings-sync-reauth-secrets = envoyer vos mots de passe et votre passeport dans la synchronisation

## Réglages › Synchronisation (ui/components/SettingsSync.svelte).

settings-section-sync = Synchronisation
settings-sync-intro = Vos données Ressac passent d'un appareil à l'autre par un dossier de votre cloud (iCloud Drive, Dropbox…). Ce dossier ne contient que des fichiers chiffrés : la clé ne quitte jamais vos appareils.
settings-sync-folder = Dossier
settings-sync-setup-title = Configurer la synchronisation
settings-sync-setup-help = Premier appareil : choisissez un dossier cloud (iCloud, Dropbox…) où Ressac crée son coffre.
settings-sync-setup-has-vault = Ce dossier contient déjà une synchronisation.
settings-sync-setup-join-instead = La rejoindre
settings-sync-join-title = Se synchroniser avec un Ressac existant
settings-sync-join-help = Choisissez le dossier où votre autre appareil synchronise.
settings-sync-no-vault = Aucune synchronisation ici : choisissez le dossier où votre autre appareil synchronise.
settings-sync-pick = Choisir un dossier…
settings-sync-unreadable = Ce dossier est illisible : choisissez-en un autre.
settings-sync-failed = L'opération n'a pas abouti : réessayez.
settings-sync-join = Rejoindre
settings-sync-join-device = Avec un autre appareil
settings-sync-join-recovery = Avec la clé de secours
settings-sync-recover-help = Saisissez les 24 mots de votre clé de secours, dans l'ordre. Vous pouvez coller la liste entière dans la première case.
settings-sync-word = Mot n° { $n }
settings-sync-bad-words = Ces mots ne correspondent pas
settings-sync-recover = Rejoindre
settings-sync-code = Code
settings-sync-code-help = Sur un appareil déjà synchronisé, ouvrez Réglages › Synchronisation et saisissez ce code.
settings-sync-code-waiting = En attente de l'accord de l'autre appareil…
settings-sync-code-waiting-help = Une fois le code saisi là-bas, l'accord arrive par le dossier synchronisé : de quelques secondes à quelques minutes selon l'outil (Syncthing, iCloud Drive…).
settings-sync-refused = Code refusé ou demande expirée, saisissez de nouveau le code
settings-sync-state = État
settings-sync-waiting = En attente des autres appareils…
settings-sync-update-needed = Mettez Ressac à jour pour continuer la synchronisation
settings-sync-passwords-primary = Mots de passe non synchronisés : un mot de passe principal Firefox est défini
settings-sync-experimental = Expérimental
settings-sync-secrets = Mots de passe et passeport
settings-sync-secrets-box = Les synchroniser depuis cet appareil
settings-sync-secrets-help = Décoché, vos mots de passe enregistrés et votre passeport restent sur cet appareil : ils ne partent pas dans le dossier et n'arrivent pas des autres appareils. Le reste se synchronise.
settings-sync-pairing-needed = Cet appareil ne fait plus partie de la synchronisation
settings-sync-repair = Rejumeler cet appareil
settings-sync-recovery = Clé de secours
settings-sync-recovery-recommended = Recommandé
settings-sync-recovery-offer = 24 mots à garder hors ligne, pour retrouver vos données si vous perdez tous vos appareils.
settings-sync-recovery-later = Plus tard
settings-sync-recovery-create = Créer la clé de secours
settings-sync-recovery-create-first = Créer une clé de secours
settings-sync-recovery-regenerate = Générer une nouvelle clé de secours
settings-sync-recovery-has = Les anciens mots n'ouvrent plus rien de ce qui est écrit ensuite.
settings-sync-recovery-none = Aucune clé de secours : si vous perdez tous vos appareils, vos données synchronisées sont perdues.
settings-sync-recovery-warning = Ces mots ouvrent tout : avec eux et un accès au dossier du cloud, n'importe qui peut lire toutes vos données synchronisées, hors ligne, sans qu'aucun appareil ne le remarque. Notez-les sur papier et gardez-les en lieu sûr. Ils ne seront plus affichés.
settings-sync-recovery-noted = J'ai noté les mots
settings-sync-recovery-check = Pour vérifier votre copie, saisissez ces trois mots.
settings-sync-recovery-wrong = Ce ne sont pas les bons mots : vérifiez votre copie.
settings-sync-recovery-again = Revoir les mots
settings-sync-recovery-verify = Vérifier
settings-sync-recovery-done = Clé de secours en place.
settings-sync-recovery-renew = Générez une nouvelle clé de secours : l'appareil retiré pourrait connaître l'ancienne.
settings-sync-devices = Appareils
settings-sync-this-device = Cet appareil
settings-sync-now = à l'instant
settings-sync-last-active = Actif { $when }
settings-sync-added-by = Ajouté par { $name }
settings-sync-added-by-removed = un appareil retiré
settings-sync-by-recovery = Clé de secours
settings-sync-by-recovery-unconfirmed = Clé de secours, non confirmé
settings-sync-confirm = Confirmer
settings-sync-confirm-refused = Confirmation refusée.
settings-sync-remove = Retirer
settings-sync-remove-refused = Impossible de retirer cet appareil pour l'instant.
settings-sync-requests = Demandes pour rejoindre
settings-sync-request-help = Saisissez le code affiché sur cet appareil.
settings-sync-approve = Approuver
settings-sync-approve-ok = Approuvé : l'appareil termine de rejoindre. S'il affiche « Code refusé », saisissez de nouveau son code.
settings-sync-approve-bad-code = Ce code n'a pas le bon format : 12 caractères, comme XXXX-XXXX-XXXX.
settings-sync-approve-unknown = Cette demande n'existe plus : relancez-la sur l'autre appareil.
settings-sync-disable-label = Désactiver la synchronisation
settings-sync-disable-help = Cet appareil oublie sa clé : pour reprendre, il faudra le rejumeler depuis un autre appareil. Vos données restent sur cet appareil.
settings-sync-disable = Désactiver
settings-sync-conflict = Conflit entre appareils retirés : rejumelez cet appareil
settings-sync-cancel-label = Annuler la demande
settings-sync-cancel-help = Cet appareil cesse d'attendre d'être ajouté : rien n'a encore été synchronisé.
