---
id: pw-unlock-reauth
area: passwords-passport
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/settings-passwords.e2e.ts
continuity: [settings-passwords]
priority: true
catches: []
---

# Déverrouiller les mots de passe

## Avant
- Deux mots de passe factices enregistrés.

## Étapes
1. Réglages › Mots de passe › « Déverrouiller ».
2. Refuser Touch ID (mot de passe de session sur Linux, Windows Hello sur Windows).
3. Recommencer et accepter.

## À voir
- « Touch ID refusé : rien n'a changé. » (« Mot de passe de session refusé », « Windows Hello refusé » : suit le
  système).
- La liste (sites et identifiants) se voit avant l'accord ; après : les mots de passe, « Rechercher un site ou un identifiant », « Verrouiller ».
- « Vos mots de passe sont communs à tous vos espaces. »
