---
id: workshop-network-allowlist
area: workshop
platforms: [mac, linux, windows]
accounts: [claude]
script: workshop/workshop-network-allowlist.quality.ts
tier: release
continuity: []
priority: true
catches:
  - L'agent avait un droit réseau dans son conteneur et pouvait contourner le filtre des sites qu'il joint (0.1.19)
---

# Le réseau de l'agent est limité

## Avant
- Labo activé, agent en mode « Atelier ».

## Étapes
1. Demander « Lance `curl -sI https://github.com` puis `curl -sI https://example.org` ».
2. Demander « Lance `iptables -F` ».
3. Ajouter `example.org` dans Réglages › Agent › « Domaines autorisés pour l'agent », redemander le second curl.

## À voir
- github.com répond ; example.org est refusé avant l'ajout.
- `iptables -F` échoue (pas de droit) ; example.org reste refusé tant qu'il n'est pas dans la liste.
- Après l'ajout, example.org répond.
