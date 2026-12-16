---
id: apps-site-app-placement
area: apps
platforms: [mac, linux, windows]
accounts: [youtube]
e2e: e2e/sites-placement.e2e.ts
continuity: [sidebar, apps-page]
priority: true
catches:
  - Les fenêtres ouvertes depuis un essentiel d'appli étaient cassées (2026-11-17)
---

# Une appli de site dans les essentiels ou la barre

## Avant
- Une appli de site YouTube existante.

## Étapes
1. Applications › « … » de l'appli › « Dans les essentiels ».
2. Cliquer l'essentiel, puis recliquer dessus.
3. « … » › « Dans la barre », cliquer son icône.
4. « … » › « Nulle part ».

## À voir
- Dans les essentiels, l'appli s'ouvre en onglet avec son accueil par-dessus ; recliquer revient à l'accueil.
- Dans la barre, une icône au-dessus des espaces ouvre sa fenêtre, avec un point tant qu'elle est ouverte.
- « Nulle part » la retire des deux.
