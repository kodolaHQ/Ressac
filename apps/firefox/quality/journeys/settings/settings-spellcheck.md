---
id: settings-spellcheck
area: settings
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/spellcheck.e2e.ts
continuity: []
priority: true
catches:
  - Pas de correction orthographique en français : le dictionnaire manquait (0.1.33)
---

# Correction orthographique en français

## Avant
- Une page de test locale avec un champ de texte.

## Étapes
1. Réglages › Général › « Correction orthographique » : cocher Français seulement.
2. Recharger la page, taper « bonjourr la maizon » dans le champ.

## À voir
- « bonjourr » et « maizon » soulignés ; clic droit propose « bonjour » et « maison ».

## Non vérifié par l'e2e
- Les propositions du clic droit.
