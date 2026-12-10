---
id: spaces-delete
area: spaces
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/sidebar.e2e.ts
continuity: [space-modal]
priority: true
catches:
  - Supprimer le passeport avec l'espace pouvait bloquer après une réinstallation de la clé (0.1.27)
---

# Supprimer un espace et son passeport

## Avant
- Un espace « Test » avec son propre profil, un onglet et un passeport avec une donnée factice.

## Étapes
1. « Réglages de l'espace » › « Supprimer l'espace ».
2. Cocher « Supprimer aussi son passeport », confirmer.
3. Valider Touch ID (mot de passe de session sur Linux, Windows Hello sur Windows).

## À voir
- La confirmation « Supprimer l'espace « Test » ? » avec « Les connexions de cet espace seront perdues. »
- Touch ID demandé une fois ; l'espace disparaît des pastilles.
- Réglages › Passeport ne liste plus son passeport. Aucun message « Le passeport n'a pas pu être supprimé ».

## Non vérifié par l'e2e
- Touch ID refusé.
