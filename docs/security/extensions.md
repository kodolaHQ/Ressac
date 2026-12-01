# Extension quarantine

Part of [Ressac's security documentation](README.md). Limits: [Known limits › Extension quarantine](limits.md#extension-quarantine).

`apps/firefox/chrome/store/quarantine.ts`. In Réglages › Confidentialité, on by default.

## What it does

The sensitive hosts (and their `www.`) are in Firefox's quarantined domains. There, an extension injects no script and loses its host rights.

So an extension you installed cannot read your mail or your bank there. An ad blocker stops blocking on those sites until you allow it.

## What Ressac adds to Firefox's quarantine

Ressac also takes away what Firefox's quarantine leaves. On a quarantined site, an extension:

- **gets no `webRequest` event** for a request to that site, nor for any request made by a page of that site: its iframes, images, fetches and shared workers, to any host, and the requests of a frame whose tab shows that site. So it neither sees nor changes their addresses, headers or cookies, nor reads their bodies (engine patches `webrequest/ChannelWrapper-cpp.patch`, `ChannelWrapper-h.patch`);
- **cannot use its `cookies` API** on a cookie sent to that site: it neither reads, sets nor hears of it. This includes a domain cookie such as `.google.com` above a listed `mail.google.com` (`parent/ext-cookies-js.patch`);
- **does not see those cookies on other sites.** The same cookies are cut out of the `Cookie` and `Set-Cookie` headers its webRequest listeners see on any other site (www.google.com). There, those listeners can neither change nor drop them (`webrequest/WebRequest-sys-mjs.patch`, one rule shared through `ExtensionPermissions-sys-mjs.patch`). This covers requests only; see the limits for `document.cookie`;
- **sees no redirect to that site:** neither the target address nor the `Location` header, and it cannot cancel that hop;
- **cannot capture it:** `tabs.captureVisibleTab`/`captureTab` refuse a tab showing that site, by address or by origin (a `blob:` page it opened) (`parent/ext-tabs-base-js.patch`).

What stays open is in the [known limits](limits.md#extension-quarantine): declarativeNetRequest blocking, proxy extensions, history, a frame of that site inside another page.

## Sub-domains

A sub-domain of a listed host is quarantined too, up to the site's registrable domain, never a public suffix (engine patch `apps/firefox/src/toolkit/components/extensions/WebExtensionPolicy-cpp.patch`).

## Recommended extensions

Extensions Mozilla recommends are quarantined like the others (engine patches `Extension-sys-mjs.patch`, `XPIDatabase-sys-mjs.patch`). So a recommended password manager stops on these sites until you allow it.

## Exempting one extension, or turning it off

- An extension stopped on the site on screen says so on its toolbar button (« {name} est arrêtée sur ce site sensible. »), and the text gives the path to allow it.
- You can exempt one extension: Gérer les extensions › « … » on the extension › « Gérer » › « Exécuter sur les sites avec restrictions » › « Autoriser ». The same path is in Réglages › Confidentialité.
- Or turn the option off. Ressac then takes its hosts out of the list, and leaves your own entries.
