---
id: agent-at-page
area: agent
platforms: [mac, linux, windows]
accounts: [claude]
script: agent/agent-discussion.quality.ts
continuity: [agent-chat]
priority: true
catches:
  - Le menu « / » se fermait pendant la frappe, et un message envoyé juste à l'ouverture se perdait (0.1.31)
---

# @page, @onglet et les commandes « / »

## Avant
- Agent connecté, un article Wikipédia affiché.

## Étapes
1. Ouvrir une discussion et envoyer aussitôt « Bonjour ».
2. Cliquer la suggestion « @page », écrire « Résume en une phrase », envoyer.
3. Taper « / » puis « cher » : le menu reste ouvert ; choisir « cherche ».
4. Sur la puce de l'onglet : « Couper l'accès ».

## À voir
- « Bonjour » part et reçoit une réponse.
- La page est lue sans carte ; sous le message, la petite ligne de la page jointe.
- Le menu « / » filtre en direct et reste ouvert.
- Après « Couper l'accès », une nouvelle lecture redemande la carte.

## Non vérifié par le test
- Le « Bonjour » envoyé dès l'ouverture de la discussion.
