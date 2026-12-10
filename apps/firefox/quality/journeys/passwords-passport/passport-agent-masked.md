---
id: passport-agent-masked
area: passwords-passport
platforms: [mac, linux, windows]
accounts: [claude]
script: passwords-passport/passport-agent-masked.quality.ts
continuity: [agent-chat]
priority: true
catches: []
---

# L'agent ne voit pas vos données

## Avant
- Passeport avec le nom factice « Camille Fontaine ». Une page de test qui l'affiche.

## Étapes
1. Demander à l'agent, avec @page, « Quel nom est écrit sur cette page ? ».
2. Pendant qu'il lit : « Voir ce qu'il ne voit pas ».
3. Coller « FR76 3000 6000 0112 3456 7890 189 » (factice) dans le champ de la discussion.

## À voir
- L'agent répond avec une étiquette (« nom masqué »), jamais « Camille Fontaine ».
- Le nom hachuré sur la page.
- Au-dessus du champ, la puce « IBAN masqué » (« Envoyer en clair » au clic). Dans le terminal du Mode avancé : « Ce
  collage contient votre IBAN. » avec « Coller masqué » / « Coller en clair ».
