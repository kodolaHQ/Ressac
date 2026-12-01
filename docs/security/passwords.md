# « Mots de passe » in Réglages

Part of [Ressac's security documentation](README.md). Limits: [Known limits › Tier 1](limits.md#mots-de-passe).

Réglages › Mots de passe lists, shows, copies, adds, edits and deletes Firefox's saved logins (`Services.logins`, the store that Firefox and the agent's `saved_login` fill read).

- **Who reaches it.** Only the settings page's document gets this API. No agent tool, MCP path, web page or other Ressac page reaches it.
- **The list** carries sites and usernames, never a password.
- **Touch ID.** Showing or copying a password, adding, editing and deleting need a Touch ID token (« gérer vos mots de passe ») held by that page.
  - Valid 5 minutes.
  - Revoked when you leave the section, hide or close the page, or the Mac sleeps or locks its screen.
- **Showing.** A shown password hides again after 20 s. A password crosses into the page only on « Afficher » or « Modifier », one login at a time.
- **Copying.** A copied password goes to the clipboard as concealed data (macOS's concealed type), which clipboard managers skip. It leaves the clipboard after 60 s, or at once when the Mac sleeps, its screen locks or Ressac quits, if the clipboard still holds it. A later copy of something else is kept.
- **Adding.** An added login must be an http(s) site with a host. It is stored as its origin. It is refused if that site already has the same username.
