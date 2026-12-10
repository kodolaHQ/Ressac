---
id: nav-extension-popup
area: navigation
platforms: [mac, linux, windows]
accounts: []
script: navigation/nav-extension-popup.quality.ts
continuity: []
priority: true
catches:
  - La fenêtre d'une extension devenait un cadre noir vide (0.1.31)
  - Le bouton d'une extension arrêtée sur un site sensible n'était pas signalé (0.1.31)
---

# Le bouton d'une extension

## Avant
- uBlock Origin installé depuis addons.mozilla.org dans le profil jetable.

## Étapes
1. Ouvrir Wikipédia, cliquer le bouton d'uBlock Origin dans la bande « Extensions ».
2. Ouvrir un site sensible de la liste (une banque, page publique), regarder le bouton.

## À voir
- La fenêtre d'uBlock Origin s'affiche avec son contenu, pas un cadre noir.
- Sur le site sensible, le bouton est grisé avec un cadenas ; son infobulle dit « uBlock Origin est arrêtée sur ce site
  sensible. Pour l'autoriser : Gérer les extensions › … ». Son compteur est masqué.
