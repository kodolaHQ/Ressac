---
id: menus-firefox-language
area: menus
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/settings.e2e.ts
continuity: []
priority: true
catches:
  - Les menus de Firefox restaient en anglais après une reconstruction complète du moteur (0.1.35)
---

# Les menus suivent la langue de Ressac

## Avant
- Langue : français.

## Étapes
1. Clic droit sur une page ; Mac : menu « Édition ».
2. Réglages › Général › « Langue » : English, recommencer.

## À voir
- En français : « Copier », « Coller », « Édition ».
- En anglais : « Copy », « Paste », « Edit ».
