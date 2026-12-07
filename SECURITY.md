# Security

Ressac is a browser that lets an AI agent read and act on web pages. Security reports are welcome and taken seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through GitHub: the repository's **Security** tab › **Report a vulnerability**.

Include what you can: the Ressac version (Réglages › À propos), steps to reproduce, and what an attacker gains. You will get an answer as fast as possible. Ressac is a small project in beta: there is no bug bounty.

Bugs in Firefox itself (Gecko, SpiderMonkey, the network stack) belong to [Mozilla's security program](https://www.mozilla.org/security/), unless one of Ressac's patches causes them.

A way around one of the protections is a vulnerability, even when it needs a crafted page.

## Supported versions

Only the latest released version gets fixes. On macOS Ressac updates itself; the Linux AppImage (alpha) updates only through an external tool, such as AppImageUpdate or Gear Lever; on Windows (alpha) it does not update itself yet: install the next version over it.

## What Ressac protects

Ressac has three usage levels, each switched on by you: **Navigateur** (no AI), **IA** (the agent, masking, the passport) and the **Labo** (experimental features). What is off is refused by the kernel and the host, not only hidden.

The design assumes **web pages are hostile**, including the ones the agent reads: a page can try to give the agent instructions (prompt injection). In short:

- **The agent runs in a container inside a small Linux VM**, not on your computer. It sees only the Ressac folder, reaches only an allowlist of domains, and never holds your API keys.
- **It reaches your browser only through Ressac**, and reading a tab needs your consent. It opens freely only addresses it read; any other address asks you first. It never presses a button or submits a form itself (outside the Labo's `run_js`). A fill always asks a card, but the page sees the fill's input events, so a page that submits on them does so after your yes.
- **What leaves is checked.** Searches and addresses the agent writes are checked for secrets and for data it read.
- **Your identifiers are masked.** The agent gets a label (`⟨iban-…⟩`) instead of your IBAN, phone or name, and Ressac puts the real value back when it fills a field, with your consent.
- **Your extensions are kept off sensitive sites**, such as your mail and your bank.
- **macOS updates are signed** (the Linux AppImage's are not yet, [see its limits](docs/security/limits.md#linux-alpha); the Windows installer is not signed and has no updates yet, [see its limits](docs/security/limits.md#windows-alpha)), and telemetry sends nothing until you say yes.

Every protection has known limits. They are published.

## Details

The full documentation is in [docs/security/](docs/security/README.md):

- [The agent](docs/security/agent.md): where it runs, what it can reach in the browser, the chat.
- [Outflow rules](docs/security/outflow.md): what leaves is checked, and the measured figures.
- [Masking (step 1)](docs/security/masking.md) and [the passport (step 2)](docs/security/passport.md).
- [« Cacher pour l'agent » and the marks](docs/security/hide-and-marks.md).
- [« Mots de passe » in Réglages](docs/security/passwords.md).
- [Pages and apps the agent builds](docs/security/built-pages.md).
- [Extension quarantine](docs/security/extensions.md).
- [Updates and telemetry](docs/security/updates-telemetry.md).
- [Known limits](docs/security/limits.md), by tier: [Navigateur](docs/security/limits.md#tier-1-navigateur), [IA](docs/security/limits.md#tier-2-ia), [Labo](docs/security/limits.md#tier-3-labo-experimental), [what differs on Linux](docs/security/limits.md#linux-alpha) and [on Windows](docs/security/limits.md#windows-alpha).

How these protections were tested, and what is not tested yet: [docs/security-testing.md](docs/security-testing.md).

## Out of scope

- What the agent does with permissions you granted it.
- Attacks that need full control of the user's computer, of Ressac's VM or of a Docker setup.
- Rate limiting and denial of service against your own machine.
