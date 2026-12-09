---
id: sync-planted-file
area: sync
platforms: [mac, linux, windows]
accounts: []
continuity: []
priority: true
catches:
  - Un fichier piégé dans le dossier (énorme, ou sans fin) pouvait bloquer ou figer Ressac (0.1.41)
  - Un morceau refusé était relu toutes les 5 secondes (relecture de la synchronisation, 0.1.41)
---

# Un fichier piégé dans le dossier de synchronisation

## Avant
- Un appareil synchronisé sur un dossier jetable.

## Étapes
1. Déposer dans le dossier un faux morceau de 256 Mo, puis un tube nommé (un fichier qui ne finit jamais).
2. Laisser tourner 2 minutes en naviguant.
3. Compter les lectures du faux morceau (trace d'accès aux fichiers).

## À voir
- Ressac reste réactif ; aucun gel, la synchronisation continue pour les vrais morceaux.
- Le faux morceau n'est lu qu'une fois, puis seulement stat-é ; pas de lecture toutes les 5 secondes.
- Aucun appareil fantôme dans « Appareils ».
