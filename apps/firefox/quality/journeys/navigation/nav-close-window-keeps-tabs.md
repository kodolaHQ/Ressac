---
id: nav-close-window-keeps-tabs
area: navigation
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/restore.e2e.ts
continuity: []
priority: true
catches:
  - Fermer une fenêtre supprimait ses onglets sans prévenir (perte d'onglets, 0.1.7)
---

# Fermer une fenêtre garde ses onglets

## Avant
- Deux fenêtres ouvertes, la seconde avec deux onglets (Wikipédia, une page de test).

## Étapes
1. Dans la seconde fenêtre, ⌘⇧W (Ctrl+Maj+W sur Linux et Windows) : « Fermer la fenêtre ».
2. Quitter Ressac, le relancer.

## À voir
- Les deux onglets de la fenêtre fermée sont dans la liste de la fenêtre qui reste.
- Après relance, ils y sont toujours.
