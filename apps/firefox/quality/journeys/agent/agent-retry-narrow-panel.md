---
id: agent-retry-narrow-panel
area: agent
platforms: [mac, linux, windows]
accounts: [claude]
script: agent/agent-retry-narrow-panel.quality.ts
continuity: [agent-panel-narrow]
priority: true
catches:
  - « Réessayer » caché dans un panneau de l'agent étroit, poussé par une longue erreur (0.1.41)
  - Navigateur et Atelier cachés dans un panneau étroit (0.1.13)
---

# Panneau étroit : tout reste à portée

## Avant
- Une erreur de démarrage de l'agent avec un long texte sans espace (build de dev : faux moteur qui échoue avec un
  identifiant ou un chemin ; build publié : couper le réseau de la machine avant d'ouvrir le panneau).

## Étapes
1. Ouvrir le panneau, le rétrécir au minimum par « Largeur du panneau agent ».
2. Attendre l'erreur.
3. Cliquer « Réessayer ».

## À voir
- « L'agent n'a pas pu démarrer : … » : le texte se coupe sur plusieurs lignes, sans barre de défilement horizontale.
- « Réessayer » entièrement visible et cliquable ; il relance le démarrage.
- « Mode de l'agent » montre « Navigateur » et « Atelier ».
