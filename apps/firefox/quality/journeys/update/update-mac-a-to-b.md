---
id: update-mac-a-to-b
area: update
platforms: [mac]
accounts: []
script: update/update-mac-a-to-b.quality.ts
continuity: [update-card, release-notes]
priority: true
tier: release
catches: []
---

# Mise à jour automatique sur Mac

## Avant
- Clone Tart jetable de `ressac-test` avec la version publiée précédente (A), des onglets, un espace, une autorisation
  caméra. Flux http sur le Mac (192.168.64.1) qui sert l'`update.xml` et le MAR de la nouvelle (B) ; politique
  `AppUpdateURL` vers lui.

## Étapes
1. Lancer A ; Réglages › À propos, « Rechercher une mise à jour » si proposé ; attendre le téléchargement.
2. « Redémarrer maintenant » (À propos ou la carte).
3. Après relance, Réglages › À propos.

## À voir
- La carte « Ressac … est prête », « Elle s'installe au redémarrage. », « Redémarrer maintenant » / « Plus tard ».
- La nouvelle version démarre sur le même profil : onglets, espaces, autorisations gardés.
- « Nouveautés » s'ouvre une fois, sur la version qui tourne ; pas à la relance suivante.
- À propos : « Version » = la nouvelle.

Le script couvre : « Redémarrer maintenant » dans À propos, la relance par Ressac lui-même, la version et le BuildID de
B, la signature (`codesign --verify --deep --strict`), aucun fichier en lecture seule. Il ne couvre pas : les textes de
la carte et « Plus tard », le profil gardé, « Nouveautés », le téléchargement par le minuteur de fond.
