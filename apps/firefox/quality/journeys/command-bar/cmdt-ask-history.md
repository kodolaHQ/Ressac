---
id: cmdt-ask-history
area: command-bar
platforms: [mac, linux, windows]
accounts: [youtube]
e2e: e2e/command-bar-ask.e2e.ts
continuity: [command-bar-ask]
priority: true
catches:
  - ⌘T « Demander » montrait des pages sans rapport avec la question (2026-11)
---

# Demander à ⌘T une page de l'historique

## Avant
- IA activée, le modèle de recherche installé (Réglages › IA locale). Une vidéo YouTube regardée hier sur un sujet
  précis (par exemple trouver un lieu à partir d'un son).

## Étapes
1. ⌘T, ⇥ pour passer à « Demander ».
2. Taper « la vidéo sur trouver un lieu à partir d'un son ».

## À voir
- La pastille « Chercher » / « Demander » avec « ⇥ pour changer » ; le champ dit « Posez une question ».
- « Recherche dans l'historique… », puis la vidéo en premier, datée « hier ».
- Entrée ouvre la vidéo.

## Non vérifié par l'e2e
- Le vrai modèle de recherche (le test en a un faux).
