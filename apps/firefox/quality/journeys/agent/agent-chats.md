---
id: agent-chats
area: agent
platforms: [mac, linux, windows]
accounts: [claude]
e2e: e2e/agent-chat.e2e.ts
continuity: [agent-chat]
priority: true
catches:
  - Impossible de sélectionner à la souris une partie d'une réponse (0.1.33)
  - Ouvrir une discussion interrompait un tri en cours (0.1.32)
---

# Plusieurs discussions

## Avant
- Agent connecté.

## Étapes
1. Deux discussions, chacune avec une question.
2. Ouvrir la liste « Discussions », passer de l'une à l'autre.
3. Sélectionner une phrase de la réponse à la souris, ⌘C (Ctrl+C ailleurs), la coller dans le champ.
4. Supprimer la première : « Supprimer cette discussion ? » › « Supprimer ».

## À voir
- La liste avec l'état de chacune (« Travaille », « Terminé … ») et « Chaque discussion a son propre contexte : elle ne
  voit pas les autres. »
- La phrase se sélectionne et se colle telle quelle.
- La discussion supprimée quitte la liste ; ses onglets passent dans « Sans discussion ».
