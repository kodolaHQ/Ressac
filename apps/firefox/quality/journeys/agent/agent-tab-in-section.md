---
id: agent-tab-in-section
area: agent
platforms: [mac, linux, windows]
accounts: [claude, google]
script: agent/agent-tab-in-section.quality.ts
continuity: [sidebar-agent-section, search-band]
priority: true
catches:
  - Le halo de l'onglet de recherche s'éteignait pendant que l'agent lisait des pages (0.1.19)
  - Une lecture de page par l'agent restait bloquée jusqu'à la fermeture de Ressac (0.1.21)
---

# L'agent cherche dans son onglet

## Avant
- Agent connecté, mode « Navigateur ».

## Étapes
1. Demander « Cherche les horaires des marées à Saint-Malo demain ».
2. Regarder la barre latérale pendant la recherche.
3. Sur l'onglet de l'agent : « Garder dans mes onglets ».

## À voir
- Une section « Agent » dans la barre, l'onglet rangé sous la discussion, marqué « Ouvert par l'agent ».
- La bande de recherche sur l'onglet dit ce que fait l'agent, avec « Arrêter » ; le halo reste allumé jusqu'à la fin.
- La vignette de l'agent par-dessus les autres onglets, avec « Voir l'onglet de l'agent ».
- La réponse arrive avec ses sources ; « Garder dans mes onglets » ramène l'onglet parmi les vôtres.

## Non vérifié par le test
- « Garder dans mes onglets » et le nom de la discussion au-dessus de l'onglet.
