# Home, first-launch welcome, import, Applications, permission cards.

home-cancel = Annuler
home-deny = Refuser
home-allow = Autoriser
home-close = Fermer
home-delete = Supprimer
home-quoted = « { $name } »
home-agent = l'agent
home-agent-cap = L'agent

## Welcome

home-welcome-label = Bienvenue dans Ressac
home-welcome-tagline = Un navigateur calme, avec un agent quand vous le voulez.
home-welcome-start = Commencer
home-welcome-sync = J'ai déjà Ressac sur un autre appareil
home-welcome-sync-title = Retrouver votre Ressac
home-welcome-sync-help = Choisissez le dossier où votre autre appareil synchronise, puis approuvez cet appareil depuis l'autre, ou tapez votre clé de secours.
home-welcome-sync-later = Continuer sans attendre
home-welcome-sync-arriving = Synchronisation en cours : vos réglages arrivent…
home-welcome-synced = Réglages repris de votre autre appareil
home-welcome-continue = Continuer
home-welcome-next = Suivant
home-welcome-resume = Reprendre l'accueil
home-welcome-back = Retour
home-welcome-later = Plus tard
home-welcome-done = Terminer
home-welcome-tier-title = Comment voulez-vous utiliser Ressac ?
home-welcome-tier-browser = Navigateur
home-welcome-tier-browser-detail = Un navigateur calme, sans IA. Rien ne tourne en arrière-plan.
home-welcome-tier-ai = IA
home-welcome-tier-ai-detail = Un agent navigue et cherche pour vous, sous vos règles : passeport, masquage, widgets, recherche par le sens. Il lui faut un compte Claude ou ChatGPT.
home-welcome-tier-ai-needs-machine = Ressac télécharge son atelier (environ { $machine }), votre agent (environ { $agent }) et un petit modèle de recherche (334 Mo).
home-welcome-tier-ai-needs = Il lui faut { PLATFORM() ->
        [macos] OrbStack (ou Docker Desktop)
       *[other] { -docker-app }
    }. Ressac télécharge votre agent (environ { $agent }) et un petit modèle de recherche (334 Mo).
home-welcome-tier-later = Vous pourrez changer d'avis dans Réglages › Agent. Les fonctions expérimentales, le labo, s'activent là aussi.
home-welcome-checking = Vérification…
home-welcome-recheck = Vérifier à nouveau
home-welcome-import-title = Vous venez d'un autre navigateur ?
home-welcome-sidebar-title = Vos onglets vivent à gauche
home-welcome-sidebar-tabs = Les onglets de l'espace en cours, en liste.
home-welcome-sidebar-spaces = Les espaces en bas : un par sujet, chacun avec son aura.
home-welcome-sidebar-command = ouvre un onglet ou cherche partout.
home-welcome-engine-title = Quel moteur de recherche ?
home-welcome-engine-intro = Ce que vous tapez dans la barre, quand ce n'est pas une adresse, part vers ce moteur.
home-welcome-engine-group = Moteur de recherche
home-welcome-engine-later = Vous pourrez le changer dans Réglages › Général.
home-welcome-appearance-title = Claire ou sombre ?
home-welcome-appearance-later = Vous pourrez la changer dans Réglages › Général.
home-welcome-agent-title = Brancher un agent
home-welcome-agent-intro = Claude Code et Codex travaillent dans un conteneur à part, sur votre { -computer }. Il leur faut { PLATFORM() ->
        [macos] OrbStack (ou Docker Desktop)
       *[other] { -docker-app }
    }.
home-welcome-docker-stopped = { $app } est installé mais arrêté.
home-welcome-docker-start = Démarrer { $app }
home-welcome-docker-absent = { -docker-app } n'est pas lancé ou pas installé.
home-welcome-docker-install = Installer { -docker-app }
home-welcome-docker-unreachable = Impossible de vérifier pour l'instant.
home-welcome-docker-ready = Docker est prêt.
home-welcome-agent-intro-machine = Claude Code et Codex travaillent dans un atelier à part, une petite machine que Ressac télécharge sur votre { -computer } (environ { $machine }).
home-welcome-machine-downloading = Préparation de l'atelier… { $percent } %
home-welcome-machine-preparing = Préparation de l'atelier…
home-welcome-machine-ready = L'atelier est prêt : Ressac le démarre quand l'agent en a besoin.
home-welcome-hyperv-enable = Activer l'Atelier
home-welcome-agent-group = Agent
home-welcome-agent-login = Vous vous connecterez la première fois que vous ouvrirez l'agent ({ $key }).
home-welcome-ai-title = La recherche par le sens
home-welcome-ai-intro = Avec { -key-command }, vous retrouvez une page par ce dont elle parle. Un petit modèle, EmbeddingGemma (334 Mo), tourne pour cela sur votre { -computer } : rien de ce qu'il lit ne quitte votre machine.
home-welcome-ai-triage = Le tri de vos widgets passe par le petit modèle de votre agent, en un appel par mise à jour.
home-welcome-models-started = Téléchargement en cours. Le suivi est dans Réglages › IA locale.
home-welcome-models-missing = Le modèle de recherche et votre agent ne sont pas encore téléchargés.
home-welcome-models-pull = Télécharger en arrière-plan
home-welcome-models-ready = Le modèle est installé.
home-welcome-models-unreachable = Impossible de vérifier pour l'instant.
home-welcome-ready-title = C'est prêt
home-welcome-space-label = Votre premier espace
home-welcome-aura-group = Aura
home-welcome-aura-choice = Aura { $name }
home-welcome-notifications-note = Pour recevoir les alertes des sites et de la veille, autorisez les notifications de Ressac dans { PLATFORM() ->
    [macos] les Réglages Système
    [windows] les Paramètres de Windows
   *[other] les paramètres du système
}.
home-welcome-notifications-open = Ouvrir les réglages de notifications
home-welcome-finish = Ouvrir le navigateur
home-welcome-page = Page { $page } sur { $total }

## Import from another browser

home-import-type-bookmarks = Favoris
home-import-type-history = Historique
home-import-type-passwords = Mots de passe
home-import-type-spaces = Espaces et onglets épinglés
home-import-type-tabs = Onglets ouverts
home-import-start-failed = L'import n'a pas pu démarrer : { $reason }
home-import-csv-result = { $count ->
    [one] { $count } mot de passe importé
   *[other] { $count } mots de passe importés
}
home-import-safari-1 = Ouvrez l'app Mots de passe.
home-import-safari-2 = Fichier › Exporter tous les mots de passe…
home-import-other-1 = Dans { $name }, ouvrez about:logins
home-import-other-2 = ⋯ › Exporter les identifiants
home-import-chromium-1 = Dans { $name }, ouvrez Paramètres › Mots de passe (le gestionnaire de mots de passe)
home-import-chromium-2 = Exporter les mots de passe › Télécharger le fichier
home-import-guide-choose = Choisissez le fichier ci-dessous.
home-import-guide-delete = Supprimez ensuite le fichier exporté : il n'est pas chiffré.
home-import-checking = Vérification…
home-import-none = Aucun autre navigateur trouvé sur ce { -computer }.
home-import-browser = Navigateur
home-import-profile = Profil
home-import-passwords = Mots de passe
home-import-csv-pick = Choisir le fichier CSV…
home-import-start = Importer
home-import-done = Import terminé.
home-import-started = Import lancé : une notification vous préviendra à la fin.
home-import-failed = { $type } : { $why }
home-import-disk-access = Ouvrir les réglages
home-import-access = macOS protège les données de { $name }. Cliquez sur « Autoriser l'accès », puis sur « Ouvrir » dans la fenêtre qui s'affiche : elle est déjà sur le bon dossier.
home-import-access-grant = Autoriser l'accès

## Release notes page

home-notes-title = Nouveautés

## Permission cards

home-request-label-devtools = Demande d'accès aux outils de développement
home-request-label-action = Demande d'accès aux résultats d'une action
home-request-label-site = Demande d'accès à une appli de site
home-request-label-history = Demande d'accès à votre historique
home-request-label-widget = Demande d'accès aux données d'un widget
home-request-label-address = L'agent veut ouvrir une adresse qu'il a écrite lui-même
home-request-label-address-found = L'agent veut ouvrir un lien qu'il a lu sur une page
home-request-label = Demande d'autorisation
home-request-address-reason = Sa raison : { $reason }
home-request-address-danger = ⚠ { $danger }
home-request-why = Pourquoi on me demande ça ?
home-request-why-1 = L'agent ouvre librement les liens qu'il trouve dans les pages qu'il lit et dans ses résultats de recherche. Cette adresse, il ne l'a trouvée nulle part : il l'a écrite lui-même.
home-request-why-1-found = L'agent ouvre librement les liens qu'il lit dans les pages. Celui-ci, Ressac l'a arrêté pour la raison en rouge ci-dessus : il vous demande d'abord.
home-request-why-2 = Une page piégée peut lui souffler une adresse qui emporte des informations vers un site inconnu. Un coup d'œil à l'adresse et à sa raison suffit ; dans le doute, « Refuser » : l'agent continue autrement.
home-request-widget-action = L'agent veut voir les résultats de l'action « { $title } » (lus avec votre compte).
home-request-widget-site = L'agent veut voir l'appli de site « { $title } » (connectée à votre compte) : ses pages et sa mémoire, pour cette conversation.
home-request-history = L'agent veut chercher et lire dans votre historique et vos favoris, pour cette conversation.
home-request-widget = Montrer les données de « { $title } » à l'agent ?
home-request-widget-no = Non
home-request-widget-conversation = Pour cette conversation
home-request-widget-always = Toujours pour ce widget
home-request-allow-conversation = Autoriser pour cette conversation
home-request-tab = L'agent veut lire l'onglet « { $title } »
home-request-allow-once = Autoriser une fois
home-request-tab-always = Toujours pour cet onglet

home-devtools-title = { $agent } veut accéder aux outils de développement
home-devtools-site = { $site } · onglet « { $tab } »
home-devtools-console = Console et erreurs
home-devtools-console-detail = Messages, erreurs JavaScript, avertissements
home-devtools-network = Réseau
home-devtools-network-detail = Requêtes et réponses de la page
home-devtools-network-sensitive = peut contenir des données de connexion
home-devtools-performance = Performances et mémoire
home-devtools-performance-detail = Profilage, instantanés mémoire
home-devtools-act = Agir sur la page
home-devtools-act-detail = Exécuter du JavaScript, modifier le DOM, recharger
home-devtools-act-sensitive = l'agent peut lire tout ce que contient la page, l'envoyer ailleurs sans vous demander, et agir en votre nom sur ce site
home-devtools-allow = Autoriser la sélection
home-devtools-note = Valable pour cette conversation · tombe si l'onglet change de site


## Applications page

home-apps-title = Applications
home-apps-filters = Filtres
home-apps-group-type = Type
home-apps-group-state = État
home-apps-filter-all = Tout
home-apps-filter-app = Applications
home-apps-filter-poc = POC et tests
home-apps-filter-no-manifest = Sans fiche
home-apps-filter-running = En marche
home-apps-filter-stopped = Arrêtées
home-apps-filter-error = En erreur
home-apps-type-app = Application
home-apps-type-poc = POC
home-apps-type-no-manifest = Sans fiche
home-apps-state-stopped = Arrêtée
home-apps-state-preparing = Préparation de l'atelier…
home-apps-state-launching = Lancement…
home-apps-state-running = En marche
home-apps-state-error = En erreur
home-apps-today = aujourd'hui
home-apps-yesterday = hier
home-apps-days-ago = il y a { $days } j
home-apps-from = depuis { $origin }
home-apps-port = port { $port }
home-apps-search = Chercher une appli…
home-apps-no-docker = Docker n'est pas lancé. La liste reste visible, mais aucune appli ne peut être lancée.
home-apps-empty = Rien ici pour l'instant. Demandez à l'agent de tester un package ou de construire une app.
home-apps-no-match = Aucune appli ne correspond.
home-apps-more = Plus d'actions
home-apps-debug = Déboguer
home-apps-stop = Arrêter
home-apps-changes = Modifications
home-apps-open = Ouvrir
home-apps-relaunch = Relancer
home-apps-launch = Lancer
home-apps-promote = Passer en application
home-apps-folder = Afficher le dossier
home-apps-sites = Sites
home-apps-site-open = Ouverte
home-apps-site-closed = Fermée
home-apps-site-edit = Modifier avec l'agent
home-apps-place-essentials = Dans les essentiels
home-apps-place-bar = Dans la barre
home-apps-place-none = Nulle part
home-apps-site-forget = Oublier ce que l'appli a retenu
home-apps-forget-confirm = Oublier tout ce que « { $name } » a retenu (séries, positions des vidéos) ?
home-apps-forget = Oublier
home-apps-site-delete-confirm = Supprimer « { $name } » ? Sa connexion et sa mémoire sont effacées, son dossier va à la corbeille.
home-apps-delete-confirm = Supprimer « { $name } » ? Son dossier sera effacé.

## External projects

home-external-title = Projets externes
home-external-ports = Ports { $ports }
home-external-no-client = aucun client
home-external-review = Modifications
home-external-forget = Oublier
home-external-connected-on = Branché le { $date }
home-external-revoke = Révoquer
home-external-none = Aucun Claude Code branché.
home-external-command = Collez cette commande dans un terminal : elle ne sera plus affichée.
home-external-copied = Copié
home-external-copy = Copier
home-external-client-name = Nom du client
home-external-confirm = Brancher
home-external-connect = Brancher un Claude Code
home-external-failed = Le branchement a échoué.

## Home page

home-empty = Aucun widget pour l'instant. Demandez à l'agent de créer le premier.
home-no-effect = Sans effet pour l'instant : le service des widgets ne répond pas (agent arrêté ?).
home-grant-not-saved = Accord non enregistré : { $error }
home-remove-confirm = Retirer « { $name } » de la page d'accueil ?
home-remove = Retirer
home-widget-hide = Masquer de l'accueil
home-widget-unreadable = Widget « { $id } » illisible : { $error }
home-widget-progress = mise à jour… { $done } / { $total }
home-widget-updating = mise à jour…
home-widget-failed = échec du { $date } : { $error }
home-widget-unknown-error = erreur inconnue
home-widget-unknown-date = date inconnue
home-widget-workshop-stopped = mise à jour impossible : atelier arrêté
home-widget-stale-since = Pas à jour depuis { $date }
home-widget-stale = Pas à jour
home-journee-failed-writer = Pas à jour : votre modèle ne répond pas
home-journee-failed-one = { $name } pas à jour
home-journee-failed-many = { $n } widgets pas à jour
home-widget-lab-required = mise à jour en pause : ce widget demande le labo (Réglages › Agent › Niveau d'usage)
home-widget-next = prochaine : { $next }
home-widget-options = Options du widget
home-widget-update-now = Mettre à jour maintenant
home-widget-workflow = Voir / modifier le workflow
home-widget-grant-public = Ce widget veut lire { $account } avec votre compte, et pourra contacter : { $public }.
home-widget-grant-private = Ce widget veut lire { $account } avec votre compte, et ne contactera aucun autre site.
home-widget-allow = Autoriser…
home-widget-code-changed = Le code a changé depuis votre accord.
home-widget-reads-public = Ce widget lira : { $public }
home-widget-reads-web = Ce widget cherche et lit le web
home-widget-reads-public-web = Ce widget lira : { $public }, et cherche et lit le web
home-widget-reads-allow = Autoriser
home-widget-waiting-turn = En attente : une autre collecte passe avant.
home-widget-resize = Redimensionner
home-widget-no-display = L'agent n'a pas encore écrit l'affichage de ce widget.
home-widget-show-data = Montrer les données à l'agent
home-widget-resume-error = Ignoré par Votre journée : { $error }
home-options = Options de l'accueil
home-migration-text = Vos widgets peuvent passer au nouveau style
home-migration-ask = Demander à l'agent
home-migration-later = Plus tard

## « Votre journée » tile

home-journee-add = Ajouter Votre journée
home-connections-add-agenda = Ajouter Agenda
home-connections-add-mails = Ajouter Mails
home-add-meteo = Ajouter la météo
home-feed-add = Ajouter un flux
home-feed-address = Un site, un sujet ou l'adresse d'un flux
home-feed-submit = Ajouter
home-feed-adding = Lecture…
home-feed-manage = Gérer les flux
home-feed-remove = Retirer
home-feed-none = Aucun flux pour le moment.
home-feed-failed = Le flux n'a pas pu être ajouté. Réessayez.
home-feed-remove-named = Retirer { $title }
home-feed-browse = Parcourir
home-feed-known = Sources connues
home-feed-categories = Catégories
home-feed-added = Ajouté
home-feed-add-named = Ajouter { $name }
home-feed-lang-fr = En français
home-feed-lang-en = En anglais
home-feed-category-news = Actualités
home-feed-category-world = International
home-feed-category-economy = Économie
home-feed-category-tech = Tech
home-feed-category-science = Science
home-feed-category-health = Santé
home-feed-category-environment = Environnement
home-feed-category-culture = Culture
home-feed-category-ideas = Idées
home-feed-category-screen = Cinéma et séries
home-feed-category-music = Musique
home-feed-category-games = Jeux vidéo
home-feed-category-sport = Sport
home-feed-category-food = Cuisine
home-feed-category-travel = Voyage
home-feed-category-motoring = Auto et moto
home-city-ask = Votre ville ?
home-city-placeholder = Rechercher une ville
home-city-none = Aucune ville trouvée
home-city-change = Changer de ville
home-ai-needed = { $n ->
    [one] 1 widget demande l'IA
   *[other] { $n } widgets demandent l'IA
}
home-ai-needed-open = Réglages
home-journee-periods = Période
home-journee-today = Aujourd'hui
home-journee-tomorrow = Demain
home-journee-week = Semaine
home-journee-today-lower = aujourd'hui
home-journee-tomorrow-lower = demain
home-journee-range = du { $from } au { $to }
home-journee-week-title = Votre semaine.
home-journee-best-day = { $name } : meilleur jour { $day }.
home-journee-now = Maintenant
home-journee-all-day = Toute la journée
home-journee-midnight = minuit
home-journee-reads = Pour le café
home-journee-mails = Mails
home-journee-later = Plus tard
home-journee-missing = { $names } : pas encore de données
home-journee-empty = Demandez à l'agent d'ajouter un widget à Votre journée.
home-journee-empty-browser = Ajoutez la météo, l'agenda, les mails ou un flux depuis le menu « ··· » de l'accueil.
home-journee-quiet = Rien de prévu pour cette période.
home-journee-back = Votre journée
home-journee-detail-meta = { $name } · mis à jour à { $time }
home-journee-show = Afficher sur l'accueil
home-journee-pin = Toujours en titre
home-journee-pin-none = Aucun

## Profile labels (grant cards, Réglages › Confidentialité)

home-profile-of = Profil de « { $spaces } »
home-profile = Profil « { $id } »

# Cartes du masquage (spec § 8) : elles nomment la valeur, jamais ne la montrent ; « Voir » la montre ici seulement.
home-request-label-mask-reveal = L'agent veut voir une valeur masquée
home-request-label-mask-fill = Remplir un champ avec vos données
home-request-label-mask-label-alert = L'agent envoie l'étiquette d'une valeur masquée
home-request-label-mask-devtools = Débloquer les outils de développement sur un onglet qui montre vos données
home-request-mask-domain = Site : { $domain }
home-request-mask-fill = Remplir { $name } dans « { $field } » sur { $where } ?
home-request-mask-devtools = Débloquer les outils de développement sur { $site } (onglet « { $tab } ») pour cette conversation ?
home-request-mask-reveal-allow = Montrer
home-request-mask-fill-allow = Remplir
home-request-mask-fill-remember-hint = Sur ce site, la donnée restera masquée pour l'agent et se remplira sans { -reauth }.
home-request-mask-alert-allow = Envoyer l'étiquette
home-request-mask-devtools-allow = Débloquer pour cette conversation
home-request-mask-see = Voir
home-request-mask-hide = Masquer
home-request-mask-see-address = Voir l'adresse
home-request-mask-hide-address = Masquer l'adresse
home-request-mask-logins = Identifiant à remplir
home-request-mask-login = Identifiant { $n }
home-connections-agenda-empty = Branchez un agenda pour l'espace { $space }
home-connections-mails-empty = Branchez Gmail ou Outlook pour l'espace { $space }
home-connections-connect = Brancher
home-connections-private = Un espace privé ne lit ni agenda ni mails.
home-journee-invite-agenda = Branchez votre agenda pour voir vos rendez-vous ici.
home-journee-invite-mails = Branchez Gmail ou Outlook pour voir vos mails importants ici.
home-journee-invite-flux = Suivez vos sites préférés : ajoutez un flux.
home-journee-invite-hide = Masquer cette suggestion
home-journee-none-agenda-today = Aucun rendez-vous aujourd'hui.
home-journee-none-agenda-tomorrow = Aucun rendez-vous demain.
home-journee-none-agenda-week = Aucun rendez-vous cette semaine.
home-journee-none-mails = Aucun mail important.
home-journee-join = Rejoindre
