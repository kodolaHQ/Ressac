---
id: home-journee-agenda
area: home-widgets
platforms: [mac, linux, windows]
accounts: []
e2e: e2e/connections.e2e.ts
continuity: [home]
priority: true
catches:
  - Un agenda mal formé pouvait bloquer Ressac, ou décaler l'heure (0.1.30, 0.1.31)
---

# L'agenda dans « Votre journée »

## Avant
- Un agenda iCal de test servi en local, avec un rendez-vous Meet aujourd'hui et un fichier mal formé à côté.

## Étapes
1. Réglages › Connexions › « Ajouter un agenda », coller l'adresse de test, « Ajouter ».
2. Ajouter aussi l'agenda mal formé.
3. Ouvrir l'accueil.

## À voir
- « Agenda ajouté. » ; le mal formé : « Cette adresse ne donne pas un agenda iCal. », sans gel.
- Le rendez-vous à la bonne heure locale, avec « Rejoindre ».
- « Rejoindre » ouvre Meet dans un onglet (ne pas entrer dans l'appel).
