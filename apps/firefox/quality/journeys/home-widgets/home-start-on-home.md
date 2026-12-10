---
id: home-start-on-home
area: home-widgets
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/restore.e2e.ts
continuity: [home]
priority: true
catches:
  - Les widgets de l'accueil s'effaçaient quand le noyau de l'agent était arrêté (0.1.13)
---

# Ressac s'ouvre sur l'accueil

## Avant
- « Ouvrir sur la page d'accueil » coché (par défaut). Météo et un flux ajoutés.

## Étapes
1. Quitter Ressac avec des onglets ouverts, le relancer.
2. Arrêter l'agent (Réglages › Atelier), revenir sur l'accueil.

## À voir
- Chaque fenêtre montre l'accueil ; les onglets sont toujours dans la liste.
- La tuile « Votre journée » avec la météo et les lectures « Pour le café ».
- L'agent arrêté, les widgets restent affichés.

## Non vérifié par le test
- La météo, « Pour le café », et les widgets gardés quand l'agent s'arrête.
