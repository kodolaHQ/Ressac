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
- VM Tart avec la version publiée précédente, des onglets, un espace, une autorisation caméra. Flux de test R2 et
  politique `AppUpdateURL` vers lui.

## Étapes
1. Lancer l'ancienne version, attendre le téléchargement.
2. Sur la carte : « Redémarrer maintenant ».
3. Après relance, Réglages › À propos.

## À voir
- La carte « Ressac … est prête », « Elle s'installe au redémarrage. », « Redémarrer maintenant » / « Plus tard ».
- La nouvelle version démarre sur le même profil : onglets, espaces, autorisations gardés.
- « Nouveautés » s'ouvre une fois, sur la version qui tourne ; pas à la relance suivante.
- À propos : « Version » = la nouvelle.
