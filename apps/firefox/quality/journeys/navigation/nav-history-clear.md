---
id: nav-history-clear
area: navigation
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/history.e2e.ts
continuity: []
priority: true
catches:
  - Effacer la dernière heure d'historique figeait Ressac (0.1.9)
  - Les mots des pages effacées restaient sur le disque et dans ⌘T (0.1.9)
---

# Historique : chercher et effacer

## Avant
- Quelques pages visitées dans l'heure (Wikipédia), dont une avec un mot rare dans son titre.

## Étapes
1. Ouvrir l'historique (⌘Y, Ctrl+Y sur Linux et Windows), « Rechercher dans l'historique » le mot rare.
2. « Effacer l'historique » › « Dernière heure ».
3. ⌘T, taper le mot rare.

## À voir
- La recherche trouve la page sous « Aujourd'hui ».
- L'effacement se fait sans gel ; ensuite « L'historique est vide. » (ou les seules pages plus anciennes).
- ⌘T ne propose plus la page dans « Historique ».
