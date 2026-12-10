---
id: apps-review-changes
area: apps
platforms: [mac, linux, windows]
accounts: [claude]
e2e: e2e/review.e2e.ts + e2e/review-comments.e2e.ts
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
- La relecture « Relecture — … » liste les fichiers, sans ceux de `node_modules/`, qu'une retouche
  ne peut pas viser.
- Le commentaire passe à « envoyé ».

## Non vérifié par le test
- L'absence des fichiers de `node_modules/` dans la liste.
