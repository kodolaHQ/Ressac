---
id: workshop-unclean-shutdown
area: workshop
platforms: [mac, linux, windows]
accounts: [claude]
script: workshop/workshop-unclean-shutdown.quality.ts
continuity: []
priority: true
tier: release
catches:
  - Après un arrêt brutal, l'agent restait bloqué sur « workshop inspect » / « graph driver info » (stockage Podman abîmé, 0.1.41)
---

# L'atelier se répare après un arrêt brutal

## Avant
- Machine démarrée, une discussion qui a répondu. Une connexion Claude dans la machine.

## Étapes
1. Repérer la couche du conteneur, dans la machine (`LIMA_HOME` = le dossier de machine jetable du run, instance
   `ressac`) :
   `LIMA_HOME=<machine du run> limactl shell --workdir / ressac sudo podman container inspect ressac-workshop -f '{{.GraphDriver.Data.UpperDir}}'`
   donne `/var/lib/containers/storage/overlay/<couche>/diff`.
2. Vider ses fichiers `link` et `lower`, comme après la coupure observée :
   `LIMA_HOME=<machine du run> limactl shell --workdir / ressac sudo truncate -s 0 /var/lib/containers/storage/overlay/<couche>/link /var/lib/containers/storage/overlay/<couche>/lower`
3. Tuer net la machine (le processus du pilote de la machine, `kill -9`), comme une coupure du Mac.
4. Relancer Ressac, ouvrir l'agent, envoyer « Bonjour ».

## À voir
- L'atelier se répare seul : le conteneur est supprimé puis recréé (au pire un démarrage plus long).
- Aucune erreur « workshop inspect » ni « getting graph driver info » dans le panneau.
- La réponse arrive, sans se reconnecter à Claude.
- Les fichiers de l'espace de travail de l'agent sont toujours là.
