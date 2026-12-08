---
id: workshop-old-machine-after-update
area: workshop
platforms: [mac, linux]
accounts: [claude]
continuity: []
priority: true
catches:
  - Après une mise à jour, « La machine de l'atelier tourne avec une autre configuration… » même en réessayant (0.1.33)
  - Une machine démarrée sous la 0.1.36 restait « endommagée » après la 0.1.37 (0.1.38)
---

# La machine de la version d'avant

## Avant
- Version précédente installée, sa machine démarrée par une discussion. Puis la nouvelle version installée par-dessus
  (voir `update-mac-a-to-b`), sans éteindre la machine.

## Étapes
1. Lancer la nouvelle version.
2. Ouvrir l'agent, envoyer « Bonjour ».

## À voir
- Pas de « tourne avec une autre configuration » ni de machine « En panne » dans Réglages › Atelier.
- Ressac redémarre la machine de lui-même ; la réponse arrive sans se reconnecter.
