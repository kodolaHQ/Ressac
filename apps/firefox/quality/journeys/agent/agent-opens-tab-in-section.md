---
id: agent-opens-tab-in-section
area: agent
platforms: [mac, linux, windows]
accounts: [claude]
script: agent/agent-opens-tab-in-section.quality.ts
continuity: [address-card, sidebar-agent-section]
priority: true
catches: []
---

# L'agent ouvre un onglet dans sa section

## Avant
- Agent connecté, mode « Navigateur ».

## Étapes
1. Demander « Ouvre https://example.org/?q=essai dans un onglet, sans chercher ».
2. À la carte « L'agent veut ouvrir une adresse qu'il a écrite lui-même », cliquer « Autoriser ».

## À voir
- La carte avec l'adresse entière.
- Après « Autoriser », l'onglet `example.org` s'ouvre dans la section « Agent » de la barre, marqué « Ouvert par
  l'agent », pas parmi vos onglets.
- L'agent répond qu'il l'a ouvert.
