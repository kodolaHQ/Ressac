---
id: apps-action-run
area: apps
platforms: [mac, linux, windows]
accounts: [claude, github]
e2e: e2e/actions-results.e2e.ts + e2e/actions-run.e2e.ts
continuity: []
priority: true
catches:
  - Le compteur d'une action restait bloqué sur « 1 / 3 » (0.1.21)
  - Lancer depuis ⌘T une action qui attend un accord n'affichait que l'erreur (2026-11)
---

# Lancer une action

## Avant
- Labo activé. Une action construite par l'agent qui lit vos notifications GitHub (lecture seule).

## Étapes
1. ⌘T, taper son nom, Entrée.
2. À la carte, choisir l'espace connecté à GitHub, « Autoriser ».
3. Attendre la fin.

## À voir
- « Autoriser l'action « … » à lire avec votre compte » avec « Cette action veut lire github.com avec votre compte ».
- Le compteur avance jusqu'au bout ; le résultat s'affiche dans la page de l'action.
