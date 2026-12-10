---
id: apps-agent-app
area: apps
platforms: [mac, linux, windows]
accounts: [claude]
script: apps/apps-by-agent.quality.ts
tier: release
continuity: [apps-page]
priority: true
catches:
  - Un projet créé pendant le démarrage de l'atelier n'apparaissait pas dans Applications (0.1.21)
---

# Une appli construite par l'agent

## Avant
- Labo activé, agent en mode « Atelier », machine arrêtée.

## Étapes
1. Demander « Fais-moi une petite appli web qui affiche l'heure en grand ».
2. Ouvrir Applications.
3. « Lancer », puis « Ouvrir ».
4. « Arrêter ».

## À voir
- Le projet apparaît dans Applications, même créé pendant le démarrage de l'atelier.
- « Lancement… » puis « En marche » ; « Ouvrir » montre l'heure.
- Après « Arrêter » : « Arrêtée ».
