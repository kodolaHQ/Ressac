---
id: settings-language
area: settings
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/settings.e2e.ts
continuity: [settings-general]
priority: true
catches:
  - Ressac.app en anglais seulement après une reconstruction complète du moteur (0.1.35)
  - La bande de recherche de l'agent restait en français quand Ressac était en anglais (0.1.19)
---

# Changer de langue

## Avant
- Langue : comme le système (français).

## Étapes
1. Réglages › Général › « Langue » : English.
2. Ouvrir ⌘T, l'accueil, un menu clic droit de page, un menu Firefox (Édition sur Mac).
3. Revenir en français.

## À voir
- Toute l'interface en anglais, menus de Firefox compris ; « L'agent parlera anglais à sa prochaine session. »
  (en anglais).
- De retour en français, plus aucun texte anglais (« Réglages », « Nouvel onglet »).
