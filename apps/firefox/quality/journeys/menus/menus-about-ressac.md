---
id: menus-about-ressac
area: menus
platforms: [mac]
accounts: []
e2e: e2e/menus.e2e.ts
continuity: [settings-about]
priority: true
catches:
  - « À propos de Ressac » ouvrait la fenêtre À propos de Firefox avec les textes de Mozilla (0.1.41)
  - Ressac plantait à l'ouverture du menu Ressac (0.1.9, corrigé en 0.1.10)
---

# « À propos de Ressac » dans la barre des menus

## Avant
- Mac, fenêtre visible (pas headless), accès Accessibilité du terminal.

## Étapes
1. Menu « Ressac » › « À propos de Ressac ».
2. Refaire depuis une fenêtre d'appli de site, puis sans aucune fenêtre ouverte.

## À voir
- Réglages › À propos s'ouvre (« Version », « Ressac … ») à chaque fois.
- Aucune fenêtre « À propos de Firefox », aucun texte « Mozilla Foundation » ni « Firefox est conçu par ».
- Ressac ne plante pas en ouvrant le menu.

## Non vérifié par le test
- L'ouverture du vrai menu (e2e/app-menu-native.e2e.ts, avant une version) et « À propos » depuis une appli de site ou sans fenêtre.
