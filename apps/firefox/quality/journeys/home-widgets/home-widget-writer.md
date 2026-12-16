---
id: home-widget-writer
area: home-widgets
platforms: [mac, linux, windows]
accounts: [claude]
script: home-widgets/home-widget-writer.quality.ts
tier: release
continuity: []
priority: true
catches:
  - Machine arrêtée, la mise à jour d'un widget était rédigée par « Votre modèle » au lieu de Claude, ou échouait (0.1.34)
---

# Un widget rédigé avec la machine arrêtée

## Avant
- Claude connecté, aucun « Votre modèle ». Rédaction : « Automatique ». Machine arrêtée. Un widget qui résume un flux.

## Étapes
1. « Mettre à jour maintenant » sur le widget.

## À voir
- La machine démarre (Réglages › Atelier « Démarrage… »), le widget se met à jour.
- Réglages › IA locale › « Rédaction » montre Claude, pas « Votre modèle ».
