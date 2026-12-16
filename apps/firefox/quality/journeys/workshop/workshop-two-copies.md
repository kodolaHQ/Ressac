---
id: workshop-two-copies
area: workshop
platforms: [mac, linux, windows]
accounts: [claude]
script: workshop/workshop-two-copies.quality.ts
tier: release
continuity: []
priority: true
catches:
  - Deux copies de Ressac pour un même utilisateur se prenaient la machine en boucle : l'agent ne s'ouvrait pas, « agent en pause » clignotait, les ventilateurs tournaient (2026-12-09)
---

# Deux copies de Ressac ouvertes en même temps

## Avant
- Une machine de l'atelier qui sert déjà un premier Ressac (une discussion ouverte).

## Étapes
1. Dans le premier Ressac, envoyer un message à l'agent.
2. Ouvrir une seconde copie de Ressac (installée ailleurs) et ouvrir son panneau de l'agent.
3. Revenir au premier et envoyer un autre message.

## À voir
- Le second dit « Un autre Ressac ouvert sur cet ordinateur utilise déjà la machine de l'atelier. Quittez-le, puis réessayez. »
- Le premier répond toujours ; la machine n'a été ni mise en pause ni redémarrée.
