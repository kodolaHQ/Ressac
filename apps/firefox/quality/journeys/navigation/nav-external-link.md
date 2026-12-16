---
id: nav-external-link
area: navigation
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/external-links.e2e.ts
continuity: []
priority: true
catches:
  - Un lien ouvert depuis une autre application remplaçait l'onglet courant (2026-11)
---

# Un lien venu d'une autre application

## Avant
- Ressac ouvert sur un onglet Wikipédia.

## Étapes
1. Depuis le terminal, ouvrir `https://fr.wikipedia.org/wiki/Ressac` avec Ressac (`open -a` sur Mac, l'appli sur
   Linux et Windows).

## À voir
- Un nouvel onglet avec l'article, l'onglet Wikipédia d'avant intact dans la liste.
- La fenêtre de Ressac passe au premier plan.

## Non vérifié par l'e2e
- La fenêtre qui passe devant les autres applis.
