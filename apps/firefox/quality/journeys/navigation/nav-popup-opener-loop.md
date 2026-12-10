---
id: nav-popup-opener-loop
area: navigation
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/tabs.e2e.ts
continuity: []
priority: true
catches:
  - Gel de 28 s pendant une connexion par fenêtre (boucle d'opener dans la garde des sites, 0.1.13 à 0.1.15)
---

# Une connexion par fenêtre ne fige pas Ressac

## Avant
- Une page de test locale qui ouvre une fenêtre `window.open(url, "auth")`, puis rouvre le même nom depuis cette
  fenêtre (la fenêtre devient son propre opener), comme une connexion « Se connecter avec… ».

## Étapes
1. Ouvrir la page de test, cliquer « Se connecter ».
2. Dans la fenêtre ouverte, cliquer « Continuer » (rouvre `auth` sur elle-même), deux fois.
3. Fermer la fenêtre, revenir à l'onglet.

## À voir
- La fenêtre s'ouvre et se recharge à chaque clic.
- Pendant tout le parcours, ⌘T s'ouvre et la barre latérale répond (pas de roue qui tourne).
- L'onglet d'origine est toujours là, sa page en marche.
