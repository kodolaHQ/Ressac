---
id: apps-site-app-memory-restart
area: apps
platforms: [mac, linux, windows]
accounts: [youtube]
e2e: e2e/sites-resume.e2e.ts
continuity: []
priority: true
catches:
  - Une appli de site perdait sa mémoire et sa reprise après un redémarrage de l'atelier (0.1.21)
---

# Une appli de site garde sa mémoire

## Avant
- Une appli de site YouTube qui reprend les vidéos à la minute.

## Étapes
1. Regarder une vidéo une minute dans l'appli, la fermer.
2. Réglages › Atelier › « Redémarrer », confirmer.
3. Rouvrir l'appli, puis la même vidéo.

## À voir
- La vidéo reprend à la minute où elle s'était arrêtée.

## Non vérifié par l'e2e
- Le redémarrage de la vraie machine (le test redémarre le service de l'hôte).
