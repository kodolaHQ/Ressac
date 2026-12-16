---
id: cmdt-ask-agent-handoff
area: command-bar
platforms: [mac, linux, windows]
accounts: [claude]
script: command-bar/cmdt-ask-agent-handoff.quality.ts
continuity: [command-bar-ask]
priority: true
catches:
  - Une question posée depuis ⌘T était perdue quand l'agent démarrait lentement (0.1.13, 0.1.20)
  - L'agent reprenait le clavier après qu'on l'avait quitté pour ⌘T (0.1.21)
---

# Passer une question de ⌘T à l'agent

## Avant
- IA activée, l'agent connecté, la machine de l'atelier arrêtée (démarrage lent).

## Étapes
1. ⌘T, ⇥ « Demander », taper « Quelle est la capitale de l'Islande ? ».
2. Choisir « Demander à l'agent ».
3. Pendant que l'agent démarre, ⌘T de nouveau, taper quelques lettres.

## À voir
- Le panneau de l'agent s'ouvre sur une discussion ; la question y arrive une fois l'agent prêt, sans la retaper.
- Les lettres tapées pendant le démarrage restent dans ⌘T : l'agent ne reprend pas le clavier.
- L'agent répond « Reykjavik ».
