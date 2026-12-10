---
id: menus-no-firefox-items
area: menus
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/menus.e2e.ts + e2e/firefox-items.e2e.ts
continuity: [tab-context-menu]
priority: true
catches:
  - Des entrées de menu menaient à des fonctions de Firefox (historique, bibliothèque, infos de la page, 2026-11-17)
---

# Les menus ne mènent pas à Firefox

## Avant
- Une page web ouverte.

## Étapes
1. Clic droit sur la page, sur une image, sur un onglet.
2. Mac : parcourir les menus Fichier, Édition, Présentation, Historique, Fenêtre.

## À voir
- Aucune entrée « Infos sur la page », « Bibliothèque », « Gestionnaire de tâches », onglets récemment fermés de Firefox.
- Le menu de l'onglet : « Épingler », « Ajouter aux essentiels », « Envoyer vers … », « Déplacer vers une nouvelle
  fenêtre », « Fermer ».
- Aucune fenêtre ni onglet Firefox ne s'ouvre en cliquant une entrée.

## Non vérifié par l'e2e
- Tous les libellés du menu d'un onglet.
