---
id: passport-typed-accent
area: passwords-passport
platforms: [mac]
accounts: []
continuity: []
priority: true
catches:
  - Un accent tapé avec une touche morte faisait perdre la protection d'un champ (0.1.29)
---

# Un accent tapé dans un champ protégé

## Avant
- Passeport avec le nom factice « Hélène Dubois ». Un formulaire de test.

## Étapes
1. Dans le champ nom, taper « H », puis l'accent par la touche morte (« ´ » puis « e »), puis « lène Dubois ».

## À voir
- Le champ reste protégé : l'agent qui lit la page voit l'étiquette, pas le nom.
