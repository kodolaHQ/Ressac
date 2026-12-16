---
id: menus-settings-item
area: menus
platforms: [mac]
accounts: []
e2e: e2e/menus.e2e.ts
continuity: [settings-general]
priority: true
catches:
  - « Réglages… » du menu ouvrait les Paramètres de Firefox (about:preferences) depuis une autre fenêtre (0.1.9, 2026-11-17)
---

# « Réglages… » depuis n'importe quelle fenêtre

## Avant
- Une fenêtre principale, une fenêtre d'appli de site, une fenêtre surgissante (popup).

## Étapes
1. Dans chacune : menu « Ressac » › « Réglages… », puis ⌘,.
2. Fermer toutes les fenêtres, menu « Ressac » › « Réglages… ».

## À voir
- Les Réglages de Ressac s'ouvrent, jamais `about:preferences`.
- Sans fenêtre, une fenêtre s'ouvre sur les Réglages.
