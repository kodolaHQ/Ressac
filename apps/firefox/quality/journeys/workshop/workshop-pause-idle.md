---
id: workshop-pause-idle
area: workshop
platforms: [mac]
accounts: [claude]
e2e: e2e/machine-pause.e2e.ts + e2e/settings.e2e.ts
continuity: [settings-workshop]
priority: true
catches:
  - Une discussion inactive gardait la machine allumée (0.1.30)
  - Le délai d'arrêt comptait les tours de sondage, pas le temps réel : la veille du Mac ne comptait pas (2026-11)
---

# La machine se met en pause et repart

## Avant
- Mac Apple silicon, macOS 14 ou plus. Une discussion ouverte qui a répondu.

## Étapes
1. Ne plus rien demander, attendre 30 secondes de plus que le dernier usage.
2. Mettre le Mac en veille quelques minutes, le réveiller (« à tester par toi » si la veille ne peut pas être pilotée).
3. Envoyer un message.

## À voir
- Réglages › Atelier passe à « En veille, elle démarre quand l'agent en a besoin » (la discussion ouverte ne la garde
  pas allumée).
- Le message repart en quelques secondes, la discussion reprend là où elle en était.
