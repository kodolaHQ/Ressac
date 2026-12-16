---
id: sync-secrets-box
area: sync
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/sync-secrets.e2e.ts
continuity: [settings-sync]
priority: true
catches:
  - La case « Mots de passe et passeport » paraissait cochée après un refus de Touch ID (0.1.41)
---

# Mots de passe et passeport dans la synchronisation

## Avant
- Deux appareils synchronisés ; sur le premier, un mot de passe factice et un passeport factice.

## Étapes
1. Second : regarder « Mots de passe et passeport ».
2. Cocher « Les synchroniser depuis cet appareil », refuser Touch ID (suit le système).
3. Recocher, accepter. Premier : cocher aussi.

## À voir
- Sur l'appareil qui rejoint, la case est décochée.
- Après le refus, elle reste décochée.
- Après accord des deux côtés, le mot de passe factice arrive sur le second.
