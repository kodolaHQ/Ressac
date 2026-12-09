---
id: workshop-fresh-machine
area: workshop
platforms: [mac, linux, windows]
accounts: [claude]
script: workshop/workshop-fresh-machine.quality.ts
continuity: [settings-workshop]
priority: true
tier: release
catches:
  - Une nouvelle machine ne démarrait plus (« La machine de l'atelier n'a pas démarré », 0.1.36, corrigé en 0.1.37)
---

# Première machine de l'atelier

## Avant
- Aucune machine (dossier de machine jetable vide, `RESSAC_VM_HOME` sur le build de dev ; compte système dédié pour
  une version publiée). IA activée. Sur Windows, Hyper-V activé ; sur Linux, KVM présent.

## Étapes
1. Ouvrir le panneau de l'agent.
2. Attendre, sans rien toucher.
3. Envoyer « Bonjour ».

## À voir
- « Préparation de l'agent… (la première fois, la construction du conteneur prend quelques minutes) », puis
  « Téléchargement de l'atelier : N % » qui avance, puis « L'atelier démarre… ».
- La discussion s'ouvre ; la réponse arrive.
- Réglages › Atelier : « Démarrée » et « … Go de mémoire · … Go sur le disque ».
