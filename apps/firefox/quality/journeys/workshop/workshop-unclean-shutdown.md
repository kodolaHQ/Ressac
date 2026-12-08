---
id: workshop-unclean-shutdown
area: workshop
platforms: [mac, linux, windows]
accounts: [claude]
continuity: []
priority: true
catches:
  - Après un arrêt brutal, l'agent restait bloqué sur « workshop inspect » / « graph driver info » (stockage Podman abîmé, 0.1.41)
---

# L'atelier se répare après un arrêt brutal

## Avant
- Machine démarrée, une discussion qui a répondu. Une connexion Claude dans la machine.

## Étapes
1. Tuer net la machine (le processus du pilote de la machine, `kill -9`), comme une coupure du Mac.
2. Vider les fichiers de lien d'une couche du conteneur, comme après la coupure observée.
3. Relancer Ressac, ouvrir l'agent, envoyer « Bonjour ».

## À voir
- Aucune erreur « workshop inspect » ni « graph driver info » ; au pire un démarrage plus long.
- La réponse arrive, sans se reconnecter à Claude.
- Les fichiers de l'espace de travail de l'agent sont toujours là.
