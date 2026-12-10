---
id: settings-privacy
area: settings
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/settings-data.e2e.ts + e2e/settings.e2e.ts
continuity: [settings-privacy]
priority: true
catches:
  - Une permission « plein écran » échouait dans la liste des sites (2026-11)
---

# Confidentialité et permissions

## Avant
- Six sites ou plus ont une permission (la recherche ne s'affiche qu'à partir de six), dont une caméra accordée.

## Étapes
1. Réglages › Confidentialité.
2. « Rechercher un site » : taper le nom du premier.
3. Retirer sa permission.

## À voir
- « Envoyer les erreurs » et « Joindre les rapports de plantage de Firefox » (désactivé par défaut).
- « Extensions hors des sites sensibles » coché.
- La recherche filtre la liste ; « Aucun site ne correspond. » pour un nom absent.
- La permission retirée disparaît ; le site redemande au prochain usage.
