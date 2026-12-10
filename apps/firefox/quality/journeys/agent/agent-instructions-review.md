---
id: agent-instructions-review
area: agent
platforms: [mac, linux, windows]
accounts: [claude]
e2e: e2e/agent-chat.e2e.ts
continuity: []
priority: true
catches:
  - La carte « Les réglages de l'agent ont changé » s'affichait pour rien sur une machine neuve (0.1.29)
---

# La relecture des consignes de l'agent

## Avant
- Machine neuve (premier démarrage de l'atelier).

## Étapes
1. Ouvrir l'agent en mode Navigateur, envoyer un message.
2. Dans l'atelier, modifier AGENTS.md à la main (une ligne ajoutée).
3. Rouvrir une discussion.

## À voir
- Au premier démarrage, aucune carte de relecture.
- Après la modification : « Les réglages de l'agent ont changé », « Consignes de l'agent », le détail replié,
  « Je l'ai demandé, garder » et « Annuler les changements ».
- « Annuler les changements » remet le fichier ; la discussion s'ouvre.
