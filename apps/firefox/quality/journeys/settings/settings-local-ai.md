---
id: settings-local-ai
area: settings
platforms: [mac, linux, windows]
accounts: [claude]
continuity: [settings-ai]
priority: true
catches:
  - « Votre modèle indisponible, Automatique utilisé » restait affiché une fois le modèle revenu (0.1.31)
  - Les champs Ollama et clé d'API débordaient de leur carte (0.1.21)
---

# IA locale et rédaction

## Avant
- IA activée, Claude connecté, Ollama sur l'hôte avec un modèle.

## Étapes
1. Réglages › IA locale.
2. « Rédaction » : « Votre modèle », arrêter Ollama, revenir ; relancer Ollama, revenir.

## À voir
- « Modèle de recherche » : « EmbeddingGemma (Google), 334 Mo … », « installé » (ou le téléchargement en %).
- Ollama arrêté : « Votre modèle ne répond pas : … » ; relancé, la ligne disparaît.
- Aucun champ ne déborde.
