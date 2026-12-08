---
id: apps-review-changes
area: apps
platforms: [mac, linux, windows]
accounts: [claude]
continuity: []
priority: true
catches:
  - Une modification d'appli pouvait se cacher dans un dossier que « Relire » ne montrait pas, comme node_modules (0.1.32)
---

# Relire ce que l'agent a changé

## Avant
- Une appli de l'agent modifiée par lui, dont un fichier sous `node_modules/`.

## Étapes
1. Applications › l'appli › « Modifications ».
2. Commenter une ligne, « Envoyer ».

## À voir
- La relecture « Relecture — … » liste tous les fichiers, celui de `node_modules/` compris.
- Le commentaire passe à « envoyé ».
