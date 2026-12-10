---
id: agent-login-card
area: agent
platforms: [mac, linux, windows]
accounts: [claude]
e2e: e2e/agent-chat.e2e.ts
continuity: [agent-login]
priority: true
catches:
  - Le panneau ne voyait pas une connexion faite ailleurs (0.1.13)
  - Le terminal de connexion de Claude coupait des lignes (0.1.29)
---

# Connexion de l'agent

## Avant
- Machine neuve, sans connexion Claude. Ne pas finir la connexion avec vos identifiants : la copie de connexion sert
  ensuite.

## Étapes
1. Ouvrir le panneau de l'agent.
2. Lire la carte, cliquer « Se connecter », regarder le terminal de connexion.
3. Fermer, copier la connexion de Claude dans la machine, revenir au panneau.

## À voir
- « Connectez votre compte Claude » avec ses trois étapes et « Pas d'abonnement ? ».
- Le terminal de connexion montre l'adresse entière, sans ligne coupée.
- Après la copie, le panneau passe à la discussion sans relance ; Réglages › Agent dit « Connecté ».
