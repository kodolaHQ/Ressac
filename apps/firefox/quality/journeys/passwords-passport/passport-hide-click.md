---
id: passport-hide-click
area: passwords-passport
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/hide.e2e.ts
continuity: []
priority: true
catches:
  - Les hachures de « Cacher pour l'agent » étaient invisibles au premier essai (2026-11-24)
---

# Cacher pour l'agent d'un clic

## Avant
- Une page de test avec un numéro de dossier factice.

## Étapes
1. « Cacher pour l'agent », cliquer le numéro.
2. Accepter Touch ID (suit le système).

## À voir
- Un message dit si la valeur est bien masquée sur cette page.
- La valeur rejoint le passeport (Réglages › Passeport, « Autre donnée »).
