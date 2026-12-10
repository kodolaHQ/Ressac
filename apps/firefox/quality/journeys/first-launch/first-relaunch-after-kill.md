---
id: first-relaunch-after-kill
area: first-launch
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/restore.e2e.ts
continuity: [sidebar]
priority: true
catches:
  - Perte des onglets normaux entre deux lancements (2026-11-15)
---

# Relancer après un arrêt brutal

## Avant
- Deux espaces, des onglets, des épinglés et des essentiels, deux fenêtres.

## Étapes
1. Tuer Ressac (`kill -9` sur son processus seulement).
2. Le relancer.

## À voir
- Les deux fenêtres, chaque espace avec ses onglets, épinglés et essentiels.
- Pas de « session neuve » ; une page qui a planté propose « Cette page a planté. » au pire.
