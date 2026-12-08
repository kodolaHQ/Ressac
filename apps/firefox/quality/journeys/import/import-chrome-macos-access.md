---
id: import-chrome-macos-access
area: import
platforms: [mac]
accounts: []
continuity: []
priority: true
catches:
  - Import depuis Chrome bloqué par macOS avec des erreurs brutes NS_ERROR_FILE_ACCESS_DENIED (testeur, 2026-11-17)
---

# Importer depuis Chrome sur un Mac récent

## Avant
- Compte système dédié, macOS 27 ou plus, Chrome installé avec des favoris, un historique et un mot de passe factice.
  Ressac lancé depuis le Finder (pas depuis un terminal), autorisations de Ressac remises à zéro.

## Étapes
1. Réglages › Données › « Importer depuis un autre navigateur », choisir Chrome, « Importer ».
2. « Autoriser l'accès », puis « Ouvrir » dans le sélecteur.

## À voir
- « macOS protège les données de Chrome. Cliquez sur « Autoriser l'accès », puis sur « Ouvrir » … ».
- Le sélecteur s'ouvre sur le dossier de Chrome.
- « Import terminé », avec les nombres ; aucun texte `NS_ERROR`.
- Annuler le sélecteur : « Accès non accordé : sans lui, Ressac ne peut pas lire les données de Chrome. »
