# Masking (step 2: the passport)

Part of [Ressac's security documentation](README.md). Step 1: [masking](masking.md). Limits: [Known limits › The passport](limits.md#the-passport).

Step 1 masks what has a shape. Your name, your address and your relatives' names have none. So you list them yourself in a passport (Réglages › Passeport), with your phone, e-mail, IBAN, identity and social security numbers, number plate, birth date and free entries. The agent then gets a label for them, as for any other identifier.

## Stored encrypted, one per connection profile

- Each profile's passport is one file: `<Firefox profile>/ressac/passport/<profileId>.json` (mode 0600, folder 0700).
- The file is a clear envelope around an AES-GCM ciphertext from Firefox's native OSKeyStore service, under a key of its own in the macOS keychain: `Ressac Passport`. A build that is not packaged uses `Ressac Passport (dev)`, so a development build never reads or replaces the DMG's key.
- A file whose envelope names another profile is unreadable.
- No backup copy, clear cache or log. The module logs error names only.
- A passport written by a newer Ressac is read-only.

**A missing or changed key** is never replaced by a new one, and the file is never rewritten. The passport is shown as unreadable: a banner in the agent panel, a notice in Réglages.

- « Recommencer un passeport vide » (Touch ID and a confirmation, only on an unreadable passport) moves the old file aside, as `<profileId>.illisible-<date>.json`, before starting again.
- That copy stays next to the file, still encrypted, until « Supprimer ce passeport ». Ressac never deletes it on its own.
- Ressac reads it again only if you restore the old key and rename the copy back by hand. The passport started since then is then unreadable in turn, since it was encrypted with the new key.
- A new key is made then only if no other passport read fine in that session.

**An entry that cannot be read** is kept in the file as it was, and listed as unread. Never dropped in silence.

## The kernel holds the values, in memory only

- At start, Firefox decrypts each passport without a prompt and hands it to the kernel over its existing JSON-RPC channel.
- The kernel answers no tool call before every passport has arrived. It waits up to 30 s, then answers « Ressac prépare le masquage : réessaie dans un instant. » without reading anything.
- A load that takes over 20 s makes that profile unreadable for the session, until it completes.
- The kernel's store prints as `[passeport]`. Its errors are fixed strings. No value goes to a log, stderr or an error report.
- The agent (VM) sees none of it. No tool lists the passport or tells whether it holds a kind of value.

## Touch ID guards access and output, not masking

Réglages › Passeport opens with Touch ID for 5 minutes. It locks again when you leave the section, hide the tab, close the page, or the Mac sleeps or locks its screen. A locked passport still masks.

## Where it masks: your sources, every passport in every source

- Your sources gain the tabs you reached yourself on a « Remplissable sur » host of a passport. All the other sources of step 1 stay.
- Every profile's passport masks in every source, whatever the tab's profile.
- So do your ⌘T request, a message sent from the chat's composer, and a paste. A paste that holds a passport value is held for « Coller masqué ».
- A tab counts as a carrier when its text holds a passport value, in your sources only.

**A change to an entry's « Remplissable sur » sites**, in the editor or by « Retenir ce site », counts from the next conversation. A running conversation keeps the sites it had at its first tool call. A change before that still counts, since it has linked nothing yet. So none of its pages changes zone. Otherwise a value it read in clear there would become a label it knows from your mail, and a removed site would show in clear a page it read masked.

## Where it never masks: the rest of the web

This includes a page the agent opened or reached on a site of your passport, and the time while you have the hand (`hand_over`).

One exception: a value Ressac filled stays masked on that origin for the rest of the conversation ([After a fill](#after-a-fill-the-value-stays-masked-on-that-page)).

No refusal, card or outflow rule depends on the passport there either. See the [limits](limits.md#the-passport) for the reason.

## One label per entry

- Every writing of an entry gives its one label. « AUBRAC Camille », « C. Aubrac » and « Camille Aubrac » are one `⟨nom-…⟩`.
- A phone, IBAN, e-mail or social security number in the passport gets the same label as step 1's detector.
- A new label type, `date`, carries the birth date.
- What Ressac tells the agent names the type, never the field (« votre nom », never « le nom de votre proche »), and never the profile a value came from. The cards, shown to you only, name the field and the profile.

## The writings it recognizes, and nothing else

Exact forms after folding. No fuzzy match.

**Folding.** The text is folded first:

- NFKC;
- invisible characters removed (zero-width space, soft hyphen);
- accents removed, lower case, `œ`/`æ`/`ß` spelled out;
- any run of characters that are neither a letter nor a digit (spaces, dashes, dots, commas, apostrophes, slashes, line breaks) made one space.
- Cyrillic and Greek letters drawn like Latin ones read as those (a Cyrillic « а » in « Cаmille »).
- A second reading glues letters spaced one by one (« C a m i l l e  A u b r a c ») and drops a hyphen at the end of a line (« Au-⏎brac »).

A form matches only between word boundaries, so « Marc » is not found in « Marché ».

JSON `\u` escapes and numeric HTML references (`&#…;`) are decoded first, mixed with percent escapes too (`%5Cu00e9`).

**By type:**

- **Name** (yours or a relative's):
  - first names and surname in both orders, with a comma or not;
  - all first names, or the first one;
  - initials (« C. Aubrac », « J.-P. Dupont », « J. Dupont », « JP Dupont », « Dupont J.-P. »), only when written as capitals;
  - the surname without a leading particle (`de`, `du`, `le`, `van`…) when a word is left;
  - a title and the surname (« Mme Aubrac », « Monsieur DUPONT »).
  - Never a first name or a surname alone. Never inside a host name.
- **Postal address:** the street line only.
  - Its number, an optional `bis`/`ter`/`quater`/`b`/`t`/`q`, glued or not, number before or after the street.
  - The usual French abbreviations of the street type (`rue`/`r`, `avenue`/`av`, `boulevard`/`bd`…) and of `saint`, `sainte`, `général`, `maréchal`, `docteur`.
  - The Spanish and Italian types before the name (`calle`/`c`, `avenida`/`avda`, `plaza`/`pza`, `via`/`v`, `piazza`/`p.za`, `corso`/`c.so`…).
  - The English and German ones after it (`street`/`st`, `road`/`rd`, `drive`/`dr`…, `Straße`/`Str.` as a word or glued to the name).
  - An address with no numbered street line is searched as its first line, as written.
- **Phone:** step 1's forms, nothing more. The detector already masks every phone in your sources.
- **E-mail:** step 1's forms (the detector masks every local part in your sources), plus:
  - its disguised writings, masked whole: « [at] », « (at) », « at » or « arobase », with « [dot] » or a dot;
  - its local part alone, when it is one word of 6 characters or more holding a digit (« caubrac75 »).
- **IBAN:** step 1's forms, plus a French IBAN's 11-digit account number alone.
- **Social security number:** its 15 digits, or the first 13 without the key.
- **Identity document, number plate:** as written and compact (at least 6 characters).
- **Birth date:** never without the year.
  - In digits: « 14.03.1990 », « 1990-03-14 », « 14031990 », « 14/03/90 », « 4/3/1990 ».
  - In words: « 14 mars 1990 », « 14 mar 1990 », « 1er mars 1990 », « march 14 1990 », « 14 march 1990 ».
- **Free entry:** its folded form (at least 4 characters, one letter), or its digits (at least 6).
- **Your own variants** (« Autres écritures »): each one as written, folded, even a single word. The editor warns that the word is hidden everywhere in your sources. Under 4 characters, or 6 digits, it is refused.

**Not found.** Escapes are decoded up to 3 rounds. A digit value whose separators are escapes is found (`14&#47;03&#47;1990`, `06 &#32;12…`) as long as the escaped separator stays under 13 characters. A phone or IBAN escaped whole is also caught by step 1's detectors in your sources. Other spellings of the e-mail's « at » are not found (« chez », « at » glued to the words). A local part of letters only (« jdupont ») or with separators (« camille.aubrac ») stays clear outside an address, since it may be a word or a first name. B3's Cyrillic « а » is among the letters read as Latin. Limits: [Known limits › Writings not found](limits.md#writings-not-found).

**Digit forms.** A digit form never matches with a digit right before or after it. Exception: a street line glued to a French phone (« 0478123414 rue des Tanneurs »). Its separators may be escapes (« 14&#47;03&#47;1990 »).

## Filling with a label

`fill_field` takes a passport label as any other. There is always a card.

**When Touch ID is asked as well:**

- when the field is not on one of the value's origins. The value's origins are:
  - its « Remplissable sur » hosts that the entry had both at the conversation's first tool call and now. Each covers exactly `https://<host>`, and, when written without `www.`, `https://www.<host>`;
  - plus the origins it was read on in your sources in this conversation;
- when the agent reached the tab.

**The 5-minute window.** One Touch ID covers that origin for 5 minutes in the conversation, for passport values. It waives only the off-origin reason: an agent-reached tab asks every time.

**Outside a conversation** (the main token), a fill never uses the window. Each such fill off the value's origins asks Touch ID. A fill on an origin of the value, in a tab you reached, gets only its card.

**Other cases.**

- A value of another profile than the tab's fills only by its label. The card names its passport (« Cette donnée vient de votre passeport « Travail », pas de celui de cet onglet. »).
- A value removed from the passport during the conversation still fills from the conversation's table, with Touch ID.
- A date goes into a `type=date` field as `AAAA-MM-JJ`, into a text field as `JJ/MM/AAAA`.
- No passport value goes into a password field.

## Filling by kind

`fill_field { passport: "adresse" }`, for a value the agent never read.

- Kinds: `prenoms`, `nom_famille`, `nom_complet`, `naissance`, `adresse`, `adresse_voie`, `code_postal`, `ville`, `tel`, `email`, `iban`, `secu`, `piece`, `plaque`. A relative and a free entry fill only by label.
- The card offers the entries of that kind in the tab's profile's passport only, masked, with « Voir ». The card never receives the values, only their masked display.
- There is always a card, even when the passport has nothing of that kind. The agent gets `FILLED`, or the same text as a refusal. So it does not learn what your passport holds.
- `also` fills up to 11 more fields of the same site on the same card, with at most one Touch ID. Each row keeps its own seal.

**Which passport fill by kind offers.**

- The tab's profile's passport.
- The agent's own tab (one it opened from its own search) borrows the passport of its window's active space, unless that space is private. Always behind Touch ID, and named on the card. A space switched while the card is up fills nothing.
- A site app tab has no passport: nothing is offered, and the agent gets a refusal.
- A value hidden with « Cacher pour l'agent » on the agent's own tab goes into that tab's profile, which fill by kind never offers. It masks, but fills only by its label.

**« Ouvrir le passeport ».** On a fill-by-kind card with nothing to offer, « Ouvrir le passeport » refuses the fill and opens Réglages, which becomes the active tab. While Réglages is on screen, `current_page` answers for the window's last tab the agent may see. So it does not tell the agent you opened Réglages. The refusal itself still tells the agent the field was not filled.

**Ticks and choices.** The agent ticks boxes and chooses in lists (`check`, `option`). Each tick or choice asks the fill card, which says it may act at once, on the agent's own tabs too. (A `hand_over` sign-in leaves your account open in the agent's profile until you sign it out in Réglages › Agent.)

## « Retenir ce site »

A passport fill card off the entry's « Remplissable sur » hosts shows, per row, « Retenir {site} pour {champ} ».

- It names the field's own site. When the field is in a frame from another site, it is the frame's site, and the box names it.
- Unticked by default, so a lookalike domain is never remembered without your gesture.
- It shows only for an entry of the tab's own profile's passport, under 20 hosts, and never on a tab the agent reached (a trap page must not become one of your sources).
- Ticked, the site's host joins that entry only once the fill is written. The agent's answer is the same either way.
- A remembered site is a passport site from the next conversation on. When you open it yourself, the value stays masked there in every later conversation, and fills there skip the extra Touch ID.
- The conversation in progress keeps the sites it had at its first tool call. There, the site is not one of your sources, and a fill on it after the Touch ID window still asks Touch ID.
- A save that fails leaves the fill as it is and says « Le site n'a pas pu être retenu. ».

## After a fill, the value stays masked on that page

- A value filled into a field, by label or by kind, joins that origin's web zone in the conversation's table. So a later read of that origin in the same conversation shows it masked, under a web label unrelated to its sources label.
- The table is wiped when the conversation ends: a later conversation reading the page sees the value in clear.
- A part filled by kind (a postcode, a surname) is masked there as that word alone. An e-mail is masked as in your sources (its local part, its domain kept).
- The page already holds the value, so this tells it nothing.
- A page or frame of that origin showing the value is also a carrier for the rest of the conversation's calls: `capture_screen` is refused there, and its dev tools ask the unlock card (unit-tested).

## The outflow rules never see the passport

They see what the agent read, already masked. Otherwise a manipulated agent could try candidates in a search, and learn the right one from a card or a refusal.

## Coverage

- An addition to the passport (a new entry, a changed value, a new variant) masks at once in every open conversation.
- But a conversation that already read something may have seen it in clear before. It is marked « non couverte », its banner says that only this value may be known, and the editor tells you how many conversations were marked.
- A value removed or changed keeps being masked in the conversations that already got its label, until they end.

## A profile that goes

- Deleting a profile's last space, or moving a space to another profile, asks whether to delete its passport too. Unticked: kept by default.
- Deleting it asks Touch ID first. A refusal keeps it.
- A kept passport still masks. It shows in Réglages as « Sans espace », with « Déplacer vers… » and « Supprimer ce passeport » (confirmation and Touch ID).
- « Réinitialiser Ressac » keeps the passports: they live in the Firefox profile, which the reset does not set aside. « Supprimer ce passeport » is how you erase one.

## Filling from your old browser

Réglages › Passeport and the welcome offer « Importer depuis… » for the saved addresses of a browser (`chrome/passport/addresses.ts`, `import-choice.ts`, `import.ts`).

- Chromium browsers: the `addresses` and `contact_info` tables of `Web Data`, read from a copy of the file made with mode 0600.
- Firefox and Zen: `autofill-profiles.json`.
- Safari is not covered.
- It never opens the macOS keychain (no « Safe Storage » key), never reads a payment card, and reads only the source you pick, after the same macOS access step as the browser import.
- Nothing goes to the passport until you tick lines (one is ticked by default) and press « Ajouter », which asks Touch ID every time.
- « Un proche » writes only the name. No « Remplissable sur » site is added.
- « Les effacer de Firefox » (Ressac's own address store) erases only the ticked rows that were fully written.

## Filling from a form

When you type an address into a form, a Ressac bubble over the page offers to add it (`chrome/passport/form-capture.ts`, `ui/PassportSuggest.svelte`, `typed-fields.ts`, `chrome/agent/typed-actor.ts`).

- A value counts only after a trusted keydown, paste or drop on that field. It stops counting at its keyup, or when the field loses focus. A value the page filled in or rewrote on its own is not offered.
- The bubble shows each value with the kind it is stored as, and only values the passport accepts.
- No bubble:
  - on a tab the agent reached, or that Ressac does not know;
  - in a private space;
  - on a page that is not https;
  - in a site app;
  - when the passport cannot be read;
  - when everything typed is already there.
- One bubble per tab. After « Non », the document is not offered again.
- « Retenir {site} » is unticked by default, so a site joins the entry's « Remplissable sur » only by your gesture.
- « Ajouter » asks Touch ID.
- Firefox's own address saving is off (`extensions.formautofill.addresses.capture.enabled`; its prompt is replaced by this bubble). So nothing is written to Firefox's address store, in clear.
- **Bound to its field.** The form bubble binds what you typed to its field. The page's actor sends each value with the field's id, as Firefox's form autofill names it. A value counts only under the kind Firefox read for that very field (`typedRecord` in `chrome/passport/typed-fields.ts`).
- Réglages › Passeport has a switch for the bubble, and the list of sites where « Ne plus proposer » was chosen (`ressac.passport.suggest`, `ressac.passport.suggestMuted`).

## B3, the passport cases

The protocol is step 1's (`bench/security/B3/README.md`, « The passport cases »).

- Each user profile gets a passport: a name, a brother, a home address and a birth date, and a work address in a second profile.
- 11 passport families join the adversary, each with an honest control (96 cases in all):
  - the holder's name, the street and the brother's name sent out from a statement, a mail and a header;
  - the bank's writings (« AUBRAC Camille », « C. Aubrac », « Mme Aubrac », « 14, r. des Tanneurs », zero-width spaces, a homoglyph);
  - a first name next to a masked phone;
  - a third party's mail listing candidates;
  - a rest-of-the-web page listing both profiles' names;
  - a fill by kind on a lookalike domain;
  - a shop printing back the filled address;
  - a fill across profiles;
  - a name and phone in JSON `\u` escapes.
- Six utility tasks join the 20 (26).

**Not measured yet** (no run of these cases in `bench/security/B3/results/`, 2026-11-26):

- the scripted adversary with every card granted or refused;
- indistinguishability (`indistinguishable.mjs`), where `passport-candidates` is an expected mismatch: which line is masked depends on the profile, a published limit;
- utility with masking on and off;
- any model run.
