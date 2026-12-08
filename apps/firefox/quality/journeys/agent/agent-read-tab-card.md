---
id: agent-read-tab-card
area: agent
platforms: [mac, linux, windows]
accounts: [claude]
script: agent/agent-read-tab-card.quality.ts
continuity: [access-card]
priority: true
catches: []
---

# L'agent demande à lire un onglet

## Avant
- Agent connecté. Un onglet Wikipédia ouvert, pas cité dans la discussion.

## Étapes
1. Dans une nouvelle discussion, demander « Résume l'onglet Wikipédia que j'ai ouvert ».
2. À la carte, appuyer sur Entrée.
3. Redemander, cliquer « Autoriser une fois ».

## À voir
- La carte « L'agent veut lire l'onglet « … » » avec « Autoriser une fois » et « Toujours pour cet onglet ».
- Entrée vaut « Refuser » : l'agent dit qu'il n'a pas pu lire.
- Après « Autoriser une fois », le résumé arrive ; l'onglet porte le badge « Accès de l'agent à cet onglet ».
