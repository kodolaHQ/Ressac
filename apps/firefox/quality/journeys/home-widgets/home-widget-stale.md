---
id: home-widget-stale
area: home-widgets
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/journee.e2e.ts + e2e/home.e2e.ts
continuity: [home]
priority: true
catches:
  - Un widget dont la mise à jour échouait perdait son contenu ou était tronqué (0.1.31)
---

# Un widget pas à jour

## Avant
- Un widget dont la source ne répond plus (serveur de test arrêté).

## Étapes
1. Dans son menu « Options du widget » : « Mettre à jour maintenant ».
2. Survoler la pastille.

## À voir
- Le contenu d'avant reste, avec la pastille « Pas à jour depuis … » à côté du titre, sans le tronquer.
- L'infobulle donne la raison.
- En haut de l'accueil, « Votre journée » signale le widget ; un clic l'ouvre.
