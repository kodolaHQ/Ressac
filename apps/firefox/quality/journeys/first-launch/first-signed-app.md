---
id: first-signed-app
area: first-launch
platforms: [mac, windows]
accounts: []
continuity: []
priority: false
catches: []
---

# Ouvrir l'application téléchargée

## Avant
- Le DMG publié (Mac), l'installateur (Windows), sur une VM neuve avec Gatekeeper actif (Mac).

## Étapes
1. Mac : ouvrir le DMG, glisser Ressac dans Applications, le lancer depuis le Finder.
2. Windows : lancer l'installateur, puis Ressac.

## À voir
- Mac : aucun blocage de Gatekeeper, pas besoin de « Ouvrir quand même » (texte de macOS, Réglages Système ›
  Confidentialité et sécurité) : l'appli est signée et notariée ; `spctl -a` l'accepte.
- Windows : l'avertissement SmartScreen attendu (installateur non signé), puis Ressac démarre.
- La fenêtre du DMG montre son fond et la flèche vers Applications.
