---
id: apps-design-mode
area: apps
platforms: [mac, linux, windows]
accounts: [claude]
e2e: e2e/design-apps.e2e.ts + e2e/design-send.e2e.ts
continuity: []
priority: true
catches:
  - Les remarques du mode design n'étaient pas envoyées quand l'agent démarrait lentement (0.1.13, 0.1.20)
---

# Le mode design

## Avant
- Une appli de l'agent ouverte, machine arrêtée.

## Étapes
1. ⌘⇧D (Ctrl+Maj+D ailleurs) : « Mode design ».
2. Cliquer le titre de l'appli, écrire « Plus gros », « Ajouter au panier ».
3. Ouvrir le « Panier », envoyer.

## À voir
- La bulle « Votre remarque sur cet élément ».
- « Panier (1) », la remarque « en attente », puis « lu » quand l'agent l'a reçue, même s'il démarrait.
- L'agent modifie le titre.

## Non vérifié par l'e2e
- Le texte de la bulle, et la retouche faite par le vrai agent.
