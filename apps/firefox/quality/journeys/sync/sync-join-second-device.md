---
id: sync-join-second-device
area: sync
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/settings-sync.e2e.ts + e2e/sync-spaces.e2e.ts
continuity: [settings-sync]
priority: true
catches:
  - « Fusionner » ou « Remplacer » laissait les discussions et l'historique sous des espaces disparus (2026-12)
---

# Rejoindre depuis un second appareil

## Avant
- Le premier appareil de `sync-setup-first-device`. Un second Ressac avec son propre dossier de données et un espace à
  lui.

## Étapes
1. Second : Réglages › Synchronisation › « Se synchroniser avec un Ressac existant » › même dossier › « Rejoindre » ›
   « Avec un autre appareil ».
2. Premier : la carte « Nouvel appareil », taper le code, « Approuver », Touch ID (suit le système).
3. Second : « Vos espaces » › « Fusionner ».

## À voir
- Le second affiche un code « XXXX-XXXX-XXXX » et « En attente de l'accord de l'autre appareil… ».
- « « … » veut rejoindre votre synchronisation. Tapez le code affiché sur cet appareil. »
- Sur le second : les espaces du premier et le sien, les épinglés, le réglage d'apparence.

## Non vérifié par l'e2e
- Deux vrais appareils.
