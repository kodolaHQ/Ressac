---
id: update-check-offline
area: update
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/update.e2e.ts
continuity: [settings-about]
priority: true
catches:
  - Une vérification échouée laissait la mise à jour dans un état sans texte (2026-11-14)
---

# Rechercher une mise à jour, à jour ou hors ligne

## Avant
- La dernière version publiée.

## Étapes
1. Réglages › À propos › « Rechercher une mise à jour ».
2. Couper le réseau, recommencer.

## À voir
- « Recherche… » puis « À jour ».
- Hors ligne : « Impossible de vérifier pour le moment ».
- Sous Windows et dans une AppImage (pas de flux de mise à jour), la ligne « Mise à jour » n'apparaît pas, sans
  erreur.
