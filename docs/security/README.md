# Ressac's security, in detail

How to report a vulnerability, and the short summary: [SECURITY.md](../../SECURITY.md).

## Usage levels

Ressac has three usage levels, each switched on by you:

- **Navigateur**: no AI.
- **IA**: the agent in Navigateur mode, masking, the passport, « Cacher pour l'agent », widgets.
- **Labo** (experimental): the Atelier, workflows and watches, actions, site and agent apps, design mode, the external MCP, `run_js` and the developer tools.

What is off is refused by the kernel and the host, not only hidden in the interface. The known limits are sorted by level.

The design assumes **web pages are hostile, including the ones the agent reads**: a page can try to give the agent instructions (prompt injection).

## The protections

| Page | What it covers |
|---|---|
| [The agent](agent.md) | Where the agent runs (VM, container, network, keys, modes), what it can reach in the browser, the chat and « Votre modèle ». |
| [Outflow rules](outflow.md) | What leaves through a search or an address is checked, and the measured figures. |
| [Masking (step 1)](masking.md) | Labels instead of your identifiers, `fill_field`, reveal and the lock, carrier tabs. |
| [The passport (step 2)](passport.md) | Your name, address and other values without a shape. |
| [« Cacher pour l'agent » and the marks](hide-and-marks.md) | Hide a value with a click; see what the agent does not see. |
| [« Mots de passe »](passwords.md) | Saved logins in Réglages. |
| [Pages and apps the agent builds](built-pages.md) | Agent pages, site apps, widgets, actions, workflows, Connexions. |
| [Extension quarantine](extensions.md) | Your extensions on sensitive sites. |
| [Sync between devices](sync.md) | The vault folder, sealed and signed chunks, pairing by code, removal by a new generation, the recovery key, what the cloud provider sees. |
| [Reviewing the sync protocol](sync-review.md) | The brief for an outside review of sync: claims to break, open questions, code map, tests. |
| [Updates and telemetry](updates-telemetry.md) | Signed updates, what telemetry sends, the local log of approvals. |
| [Known limits](limits.md) | What stays open, by tier: Navigateur, IA, Labo; and what differs on Linux (alpha). |

How these protections were tested, and what is not tested yet: [docs/security-testing.md](../security-testing.md).
