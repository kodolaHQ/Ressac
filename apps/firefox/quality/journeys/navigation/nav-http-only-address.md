---
id: nav-http-only-address
area: navigation
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/command-bar.e2e.ts
continuity: []
priority: true
catches:
  - Une adresse tapée sans https:// ne s'ouvrait pas quand le site ne répond qu'en http (box internet, 0.1.25)
---

# Une adresse qui ne répond qu'en http

## Avant
- Un serveur de test local qui ne répond qu'en http, sur un nom local (comme la page d'une box).

## Étapes
1. ⌘T, taper le nom sans `http://`, Entrée.

## À voir
- La page du serveur s'affiche (Ressac a essayé https puis http).
- Le cadenas ouvert : « Connexion non sécurisée ».
