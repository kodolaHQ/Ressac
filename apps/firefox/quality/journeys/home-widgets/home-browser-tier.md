---
id: home-browser-tier
area: home-widgets
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/ai-off.e2e.ts + e2e/home-sources.e2e.ts
continuity: [home-ai-off]
priority: true
catches:
  - « L'IA est en veille » restait affiché après « Plus tard » puis activation dans Réglages (2026-11-15)
---

# L'accueil sans IA

## Avant
- Mode Navigateur (IA éteinte), un widget qui demande l'IA.

## Étapes
1. Ouvrir l'accueil.
2. Ouvrir le panneau de l'agent : « Plus tard ».
3. Réglages › Agent › « IA » : l'activer. Revenir à l'accueil.

## À voir
- La tuile et la météo ; le widget à IA s'efface et la ligne « 1 widget demande l'IA » ouvre les Réglages.
- La carte « L'IA est en veille » avec « Activer l'IA » / « Plus tard ».
- Après activation, plus aucune carte « L'IA est en veille ».
