# Sync between your devices (the vault)

Part of [Ressac's security documentation](README.md).

Ressac can keep some of your data the same on several devices through a folder you choose, usually one a cloud provider already syncs (iCloud Drive, Dropbox, a NAS). Ressac talks to no server of its own for this: it writes encrypted, signed files into that folder and reads the other devices' files from it. This page covers the vault, adding a device (pairing), removing one, and the recovery key. What it syncs today is the synced settings, spaces, open tabs, agent conversations, browsing history (visits), the home's Météo place and Flux feeds, saved passwords, the passport and your answers to sites' permission requests: see [What syncs today](#what-syncs-today). The open limits are at the end, in [Known limits](#known-limits).

## Who this protects against

- **The cloud provider, or anyone who can read or change the folder.** It never holds a key. It can read nothing in the files, and it cannot make a device accept a record that no member of the vault wrote. It can still delay, hide, delete or roll back files: that can stop sync or slow it down, and a few such cases weaken a removal or a recovery (see [Known limits](#known-limits)).
- **A removed device.** You remove a device you lost, sold or no longer trust. It keeps everything it had already read. It must not read anything written after its removal, and it must not be able to pass for another device.
- **Someone who found your recovery words.** The 24 words open the vault on their own, by design. With them and access to the folder, someone can read everything that was synced. What Ressac does is make such an entry visible to your other devices, keep it from pushing them out with the stock app, and let you shut the words off by making new ones.

Your own device is not in this list. Whoever can read your profile folder and your system's key store has what that device has: see [Local state](#local-state).

## Words used on this page

- **Device**: one Ressac install, known by a random id (a UUID).
- **Member**: a device the others accept. Each member has two key pairs: an X25519 pair, to receive keys, and an Ed25519 pair, to sign what it writes.
- **Pin**: a member's two public keys, as a device first accepted them. A pin is never replaced. A device reads only folders whose writer it has pinned.
- **Chunk**: one file of records written by one device. Chunks are numbered from 1 and never edited.
- **Generation**: one log space of the vault, with its own key and its own list of members. The vault starts in generation 1. Removing a device opens the next generation, without it. A generation's name is `<n>-<creator id>`: its level `n` and the device that opened it. That name is also how a device names the key of that generation.
- **Key file**: a generation's key, wrapped (encrypted) for one member. Only that member can open it.
- **Snapshot**: what the device that opens a generation writes first in it: every record it knows, then a `gen` record listing the new generation's members.
- **Vouch**: a member's record that accepts a new device. The other members accept the new device on reading it.
- **Recovery member**: a member that is not a device. It stands for the 24 words.

## What the folder holds

Everything sits in `<chosen folder>/Ressac Sync`, so it never mixes with your own files:

- `vault.json`: format, `vaultId`, `minWriter`. No secret. Written once by the device that creates the vault (`fsync`ed then renamed, so a power cut never leaves an empty header).
- `gens/<n>-<creator id>/`, one folder per generation:
  - `devices/<device id>/<seq, 8 digits>.chunk`: each device's chunks in that generation.
  - `keys/<member id>.key`: one key file per member, written by the generation's creator. Generation 1 has none: its key was made by the vault's creator, and later devices get it by pairing.
  - `keys/recovery-<fingerprint>.key`: the key file of the recovery member, when the vault has recovery words. The fingerprint is the first 16 hex characters of SHA-256 of the recovery member's public key. No device may take an id starting with `recovery-`.
- `devices/<device id>/join.json`: a device asking to join (its X25519 public key, its name, its platform). Deleted by that device once it has joined.
- `devices/<approver id>/keys/pair/<joiner id>.key`: what an approving device hands a joining one. Deleted once the joiner has written a chunk the approver read.

**A device writes only in its own folders**: its chunk folder in each generation, its `join.json`, its pair files, and the whole folder of a generation it opens (its `keys/` and its snapshot). It never edits or deletes a chunk. Two devices creating a vault in the same empty folder at once is not handled yet: one of them ends on « pairing needed ». The same goes for any device whose `vault.json` was replaced by another vault's (the folder recreated): it writes nothing there.

## How a chunk is sealed and signed

- AES-256-GCM with the generation's key, a random 12-byte nonce, a 16-byte tag. The sealed part is `nonce ‖ ciphertext ‖ tag`.
- The authenticated data is `${vaultId}/${generation}/${deviceId}/${seq}`. A chunk copied into another vault, generation, device folder or position fails to open.
- The writer then appends its Ed25519 signature (64 bytes) over that authenticated data followed by the sealed part. Every member holds the generation key, so the key alone cannot tell writers apart: the signature does. When the writer is pinned, the signature is checked **before** anything is decrypted.
- Written to a dot-named temporary file, `fsync`ed, then renamed. A reader never sees a half file, and a crash leaves no empty chunk.
- A chunk that does not open, is not signed by the folder's pinned device, or is missing (still syncing, a cloud placeholder) stops the reading of **that device in that generation** at that chunk, and the next pass tries again. Records after it are not read out of order.
- Records that do open are checked for shape before use.

## The keys each device holds

Each device keeps one **keyring** in the system's key store:

- the key of its current generation and of the one before (for a moment, also the key of a generation it left for one opened beside it), each 32 random bytes, named by the generation;
- its X25519 private key and its Ed25519 private key;
- when the vault has recovery words: the recovery member's public key and the secret salt `S` (see [The recovery key](#the-recovery-key)), and while new words are being put in place, the next recovery member too.

Where it is stored:

- **macOS:** the keychain (service `ressac-sync-vault`).
- **Linux and Windows:** a file in `<data dir>/secrets`, readable by this user only, sealed by Gecko's `nsIOSKeyStore`. That store uses the system's secret store (libsecret, Credential Manager). Where it does not answer (a Linux desktop with no Secret Service running, such as a bare Hyprland or Sway), Gecko fails instead of falling back, so Ressac seals the file with the profile's NSS database itself, as Firefox does its saved passwords: a weaker protection, whoever can read the profile can unseal it. Not under a Firefox primary password, which would prompt: the join then fails with « Écriture au trousseau impossible ».

Rules:

- The keyring is stored as base64 of JSON, with its `vaultId`. A keyring is used only for that vault.
- **It is capped at 3,800 characters.** On macOS it goes through `security -i`, whose input line holds 4,096 bytes (from Apple's source as remembered, not measured on a Mac). A full keyring is about 950 characters. One that would not fit is refused with an error, never truncated.
- Never in the folder, never in `state.json`, never in a log.
- « Désactiver » forgets the keyring and the local state, and leaves the folder as it is.
- A keyring the store could not read at start (a keyring still locked at login) is asked again at each pass.
- A keyring without its local state (the state file lost) is not used: its pins cannot be rebuilt from a folder anyone may write to. The device shows « pairing needed ».

## Order without a clock

A record's version is a Lamport counter plus the device id. A higher counter wins; on a tie, the greater device id wins, so every pair of versions has one winner on every device. A local write takes a counter above everything the device has written or seen. **No wall clock orders anything**, so a device with a wrong date cannot overwrite newer data, and the order does not depend on the cloud's file times.

The clock is read only for these, never to order records:

- **Display:** « last active », from the newest chunk's modification time.
- **The pairing code's lifetime:** a new code every 10 minutes.
- **Approval expiry:** an approval is dropped after 1 hour.
- **The 7-day rule** of the recovery key, from chunk modification times (see below).

## Pairing a new device

Pairing makes a new device B a member, through a device A that is already one. The cloud carries every file between them, so the design assumes it reads and may change all of them. The one thing it never sees is a short code that you carry from B's screen to A by hand.

1. **B asks.** In Réglages › Synchronisation › Rejoindre › Avec un autre appareil, B draws a random device id, an X25519 key pair and an Ed25519 key pair. It writes `devices/<B>/join.json` with its X25519 public key, its name and its platform, in the clear. It shows a **code**: 12 characters of Crockford base32 (no I, L, O or U), `XXXX-XXXX-XXXX`, so 60 random bits. The code is never written to disk or to the folder, never logged. B shows a new one every 10 minutes, and touches its `join.json` then.
2. **A lists the request.** A lists a `join.json` only for a device that is not a member and never was: a removed device can never be keyed again by a `join.json` planted under its id. A request untouched for an hour is not listed: its device went away mid-join (B's waiting lives in memory). A shows a request in a dialog (`setSyncRequest`, volatile state); « Refuser » hides it on A until restart.
3. **You type B's code on A**, after a reauthentication (Touch ID on macOS; polkit or the session password on Linux). A must itself be fully in the vault (status « on »).
4. **A stretches the code with scrypt** (N = 2^17, r = 8, p = 1, 32 bytes out; about 128 MiB and a fraction of a second per try). The scrypt salt is `ressac-pair/<vaultId>/<A>/<B>`: the result is bound to this vault, this approver and this joiner.
5. **A wraps the vault's current state for B.** The payload is the current generation's name, its key, the members' pins, and the recovery member's public key and `S` if there is one. The wrap: a fresh X25519 key pair, an ECDH secret with B's public key, a key from HKDF-SHA256 over that secret, salted with the stretched code, with info `ressac-pair/<vaultId>/<A>/<B>`; the payload is sealed with AES-256-GCM under that key, with the same info as authenticated data. A signs the result and writes it as `devices/<A>/keys/pair/<B>.key`.
6. **A remembers the approval:** B's public key, a proof key `HKDF(stretched code, "ressac-vouch")` (never the code), and the time. It is kept for 1 hour, and dropped when the vault moves to a new generation (or if it moved while A was computing).
7. **B opens it.** B looks for a pair file for itself in each device's folder, stretches its code with that folder's id, and opens. The file must also be signed by the approver's key as the payload's own member table gives it. Anything that fails shows « Code refusé ou demande expirée, saisissez de nouveau le code »: a wrong code, a pair file from before a new code, or a file the cloud planted.
8. **B writes its own record** in its first chunk of the generation: its two public keys, `joined: "pairing"`, `by: <A>`, and a **proof**: HMAC-SHA256 of its id and both public keys, keyed with the proof key it derives from the same code. B pins the members it got and deletes its `join.json`. Until a vouch reaches it, B shows « En attente » (`waiting`): it writes, but only A reads it.
9. **A vouches.** A reads B's folder only while it holds a live approval for B. It accepts B's first chunk only if the record in it has the public key B asked with, names A, and carries a proof that checks against the proof key. A then pins B and writes a record for B (the vouch). Every other member pins B when it reads a vouch from a member it already pins. B leaves « En attente » when it reads the vouch for itself.

Why the cloud cannot slip itself in:

- **It cannot read the pair file.** It does not hold B's private key.
- **Swapping B's public key for its own gets it a file it cannot open** without the code. To guess the code offline it must run scrypt for each of up to 2^60 codes. The 10-minute lifetime does not bound this guessing (a pair file can be copied); the 60 bits and scrypt do.
- **It cannot get vouched.** The vouch needs a proof made from the code. That also stops a removed device that still writes in the folder from planting a fake "first chunk" for a joiner.
- **It cannot redirect the pairing.** The approver's id is in the scrypt salt, the wrap's info and the signature: a pair file moved to another folder does not open.

A wrong code or a swapped key never makes a member: B records itself only after the wrap opened, so no member ever holds a pin that did not come with the code.

A device that pairs vouches for others too: every member is trusted to add devices. The device list shows « Ajouté par <name> » on each paired device, so a device you do not know can be traced to the one that added it. Removing a device does not remove the devices it added: remove them one by one.

## Removing a device: a new generation

A removal (Retirer, after a reauthentication) never edits the current generation. The removing device A opens the next one, without the removed device C, and every other device moves there. C holds no key of it.

### Opening a generation

1. A notes in its state what it is opening (`<n+1>-<A>`, and who is left out), before writing anything. A crash at any step is finished at the next pass, with the same key; a removal asked meanwhile joins the same opening and makes A draw a new key.
2. A draws a new 32-byte key.
3. **A writes one key file per remaining member**, wrapped to that member's pinned X25519 key: ECDH with a fresh key pair, HKDF-SHA256, AES-256-GCM, info `ressac-gen/<vaultId>/<n+1>-<A>/<member>`. The HKDF salt is **the key of generation n**. A signs each file, over its info and the name of generation n.
   - The salt is what stops a planted key file. Public keys are public (anyone can read a `join.json`, and pins are not secret), so without it the cloud could wrap a key of its choosing to a member and have it seal new data under that key. With it, only a holder of generation n's key can make a file that opens.
   - Left out, besides C: any recovered device not yet confirmed, unless A is that device (see [The recovery key](#the-recovery-key)).
4. If the vault has recovery words, A writes a key file for the recovery member too, salted with `S` instead.
5. **A writes its snapshot** in the new generation: every record it knows, with their versions, C's device record replaced by a tombstone (a deletion marker), then the `gen` record: the generation it comes from, the members (their names and pins) and the recovery member's public key and `S`. A snapshot is cut into chunks of 1,000 records.
6. A stores the new key in its keyring and moves itself, like every other device.

A device record cannot remove a member: inside a generation, records can add members (a vouch) but never remove one or change its keys. A removed device's tombstone is final: it can only come back by pairing again, as a new device.

### Moving

At each pass, before reading, a device looks for generations at level n+1 opened from its current one. It takes one only when all of this holds:

- its creator is a pinned member of the current generation;
- a key file for this device is there, signed by that creator for a generation that comes from the current one, and it opens with the current key as salt;
- the creator's snapshot is complete and readable, ends in a `gen` record coming from the current generation, lists this device as a member, and gives every member it keeps the same pins this device has.

Then it moves: it adopts the key, pins the members listed, merges the snapshot by version (nothing it holds locally is lost), and sends again, in the new generation, every record it holds newer than the snapshot's. Other devices' device records are not carried (membership is the new generation's to say). Approvals are dropped. It no longer reads the old generation. It moves one level at a time, since each key file is salted with the key of the level before.

### Held: waiting or « pairing needed »

A device that sees a member's generation at n+1 that it cannot enter **stops writing** (it still reads):

- **« En attente »** (`waiting`) when its own key file there opens but the snapshot is not all there yet (still syncing).
- **« pairing needed »** (« Cet appareil ne fait plus partie de la synchronisation ») when it was left out: it was removed.

Changes made meanwhile are kept in `pending` and sent once the device is in again. A device that was removed, or that is in « Conflit », pairs again (« Rejumeler cet appareil ») as a new device and keeps the changes it never sent.

### Two generations opened at once (forks)

Two devices may each open level n+1 at the same time, for example two removals on two devices. Every device picks the same one:

1. A generation whose creator another one at that level leaves out loses (it is a removed device's).
2. If two leave each other's creator out, there is no telling which removal is the honest one: see « Conflit » below.
3. Otherwise the one whose creator id sorts lowest wins.

A device whose own generation lost, or that sits in the losing one, enters the winner and **redoes the removals** the winner lacks: what it was excluding, what the losing generation had excluded (when the winner kept that generation's creator), and the devices those removed devices added there (a member of the winner, vouched for or confirmed by an excluded device, that the losing generation did not have). It then opens n+2 from the winner. So a removal is not lost to a race, and a removed device cannot keep its key through devices it added in a generation a late device was still reading.

That redo is automatic. It waits when another member (not one it excludes) has already opened a complete next generation: the device enters that one first and weighs the redo again from there, so an honest late device does not fork the line.

This is resolved one level deep. A fork found two or more levels behind the current generation (a removed device led some devices off, or a line split) is resolved only when it changes nothing: its creator is still a member here, would have lost on its id, and wrote a key file for the creator of the generation taken. While that key file is missing, the device is held in « En attente » (not saved: the next start looks again). Any other deep fork is a « Conflit ».

### « Conflit »

A device in conflict shows « Conflit entre appareils retirés : rejumelez cet appareil ». The state is saved, so it survives a restart. Nothing is read or written there, a removal is refused, and changes stay pending. The way out is to pair the device again. A device stalls instead of following a line a removed device may control.

## The recovery key

24 words, to open your data if you lose every device. Réglages › Synchronisation › Créer une clé de secours (after a reauthentication).

**What they are.** 32 random bytes, written as 24 BIP39 English words: 11 bits per word, the last 8 bits a SHA-256 checksum, so a mistyped word is caught. The 32 bytes are never stored: they are shown once, and you check your copy by typing three of them. From them come, with HKDF-SHA256:

- the recovery member's X25519 key pair (info `ressac-recovery-x25519`), whose public key every member holds;
- the salt `S` (info `ressac-recovery-salt`).

**The recovery member is a member of every generation.** Each generation's creator writes a key file for it, wrapped to its public key and salted with `S`. Every member keeps `S` in its keyring so it can write that file; `S` reaches a device only encrypted, in the pairing payload and in each `gen` record. The cloud does not know `S`, so it cannot wrap a key that opens for a recovering device.

**Recovering**, on a device with no keys (Rejoindre › Avec la clé de secours):

1. The device takes the highest generation level whose recovery key file opens with the words.
2. It reads that generation's snapshot. The creator's signing key is in the `gen` record that ends it; that record and the key file's signature are both checked against it.
3. Among several generations at that level, it picks the one every device picks (the fork rule above).
4. It draws its own id and key pairs, pins that generation's members and writes its record: `joined: "recovery"` and a proof, HMAC-SHA256 of its id and both public keys keyed with `HKDF(S, "ressac-recovery-vouch")`. Members check that proof in place of an approver's vouch. A recovered device that claims to be confirmed already, or one removed before, is refused.

**Your other devices see it.** A notice says « Un appareil a rejoint la synchronisation avec la clé de secours : « <name> ». Si ce n'est pas vous, retirez-le, puis générez une nouvelle clé de secours. », and the device list marks it « Clé de secours » until a device confirms it.

**Until it is confirmed**, a recovered device:

- **gets no key of a generation another device opens.** It is left out like a removed device. If it was really you, recover again (or confirm it first). This also stops a removed device that kept `S` from planting a fake "recovered" device in an old generation and having a late device carry it into the new one.
- **cannot remove a device, nor make new words, nor approve a pairing**, while any other member has written in the last 7 days.
- **can never confirm another device**, whatever the dates.
- **vouches for nobody in the eyes of the other members.** If it approves a pairing all the same (after 7 silent days, or because it runs a patched Ressac), the other members set its vouch aside: until a member confirms the recovered device, the device it brought in is no member for them, its confirmation of anything counts for nothing, and it gets no key of a generation they open. Once a member confirms the recovered device, each member takes the vouches it set aside, so a confirmation read later than the vouch (cloud lag) loses no honest pairing. If the recovered device is removed first, its vouches go with it.

So someone holding the words and the stock app cannot bring in a second device of their own, have it confirm the first, and then remove yours.

**Confirm** (after a reauthentication) is done from another member that is not itself an unconfirmed recovery. It writes `confirmedBy` on the device's record. Only a confirmation written by the confirming member itself counts.

**The 7-day rule** reads the modification times of each other member's newest chunk, in the current and the previous generation. A member with no chunk there counts as silent. So that "has written" means "is running", every device that is fully in sync writes one small `alive` record when it has written nothing in the current generation for 24 hours (and on its first pass in a generation it has not written in). The record carries a time and nothing else; no device acts on it. It costs one small chunk per device per day in the cloud folder, until compaction. The rule is meant for the case where you lost every device: a week after the last one went silent, the recovered device may remove the lost ones, make new words and approve a pairing. It is **client-side**: it stops someone using the stock app. Someone holding the words can also patch Ressac to skip it, or set back the modification times of the files in the folder. The words are what matters: **keep them offline.**

**New words** (Générer une nouvelle clé de secours) open a new generation whose recovery member is the new one: the old words open nothing written from then on. Unconfirmed recovered devices are left out of it, as of any generation. The new words are shown only once the vault is on a generation they open; if that fails, the old ones go on working.

## Local state

`<data dir>/sync/state.json` holds the vault id, this device's id, its counter, its current generation with the ones before and the members' pins of each, its next chunk number, a cursor per other device, the records it knows (their versions and values), the changes still waiting to be sent, its pending approvals (public key, proof key, time), the generation it is opening if any, and whether it is in conflict or waiting. It is **plaintext on this device's disk**, with the same trust as the rest of the profile: whoever can read your profile folder can read it. No key is in it, but the proof key of an approval less than an hour old is. Encryption protects what leaves the device, not the device itself.

The exception is the data of `login` and `passport` records (saved passwords and passport entries): in `state.json`, in the records known and in the changes waiting, each one's value is sealed with AES-256-GCM (the kind and id as authenticated data) under a key of its own, `ressac-sync-seal`, kept in the macOS keychain (elsewhere, in the same sealed store as the keyring). Tombstones and record ids stay in clear. A seal key lost or not readable at start (also a keychain still locked at load: it reads as no key) drops those sealed copies; the engine then re-reads them from the vault's chunks before it hands them out again, applies nothing and tombstones nothing, and writes a new seal key at the next save.

## What the cloud provider sees

- File and folder names: device ids, the number of chunks, the generations (so how many removals and new words there were, and which device made each), the member ids of each generation (from the key file names), the recovery member's fingerprint, who approved whom (pair files).
- In clear: the `join.json` of a device asking to join: its public key, **its name and its platform**.
- Sizes and modification times, so the number of devices and how often you change something.
- Not the content: the settings, their names, the members' names and keys in the `gen` records, and the recovery salt are all inside encrypted chunks or wraps.

## Other guards

- Every file read from the folder must be a regular file under a size cap: 256 MiB for a chunk, 1 MiB for a key file, a pair file, a `join.json` or `vault.json`. A larger file, or a named pipe, is treated like one that does not open, so a planted file cannot exhaust memory or hang a pass. A device never writes a chunk over the cap: the change stays pending with an error. Changes are not split across chunks yet (a snapshot is), so more than 256 MiB of changes waiting at once would stay stuck there; far above what passwords, settings and history weigh.
- A device folder nobody may sign for (no member pinned there, no approval waiting, no recovery key in the vault) is never read, whatever it holds. With a recovery key or an approval waiting, an unknown folder may hold a new device's first chunk, so it is read, under the chunk cap; once read and refused, a chunk is not read again until its file (inode, size, modification and change times) or what decides its signer (a pin, an approval, the recovery key) changes, so a planted one costs one stat per pass. A chunk that could not be read (an I/O error, a cloud file not downloaded yet) is tried again at the next pass.
- A device's last activity (the once-a-day « alive » record, the 7-day rule for recovered devices, the devices list) is the date of the last chunk this device wrote or verified for it, plus the next few in a row for another device: a new file planted far past it, or right after it with an old date, neither hides a device's activity nor makes a device write at every poll. The dates themselves are the folder's: whoever can write it can re-date or delete the real chunks ([Known limits](#known-limits)).
- Records from another device are applied without being sent back out (no echo).
- A field this Ressac does not know is kept when it rewrites a record.
- `minWriter` is the oldest Ressac that can write this vault format (0.1.39 for format 1: the version the sync code was built on; no release at or below it carries sync code), not the creator's version: it moves only when the format changes, so an older but compatible device keeps syncing. A Ressac older than it neither reads nor writes, and moves no cursor: « update needed ».
- A change the vault refuses (`vault.json` missing or unreadable, « update needed », held, in conflict) or whose chunk fails to write is kept in `state.json` (`pending`, last change per item wins) and sent on the next pass that finds the vault usable. A device that cannot write still reads the others, except in conflict.
- A resend at start (`ifAbsent`) never overwrites what this device has already read from the vault, such as another device's newer choice.
- An unreadable `vault.json` is never replaced by a new vault.
- The pairing code and the recovery words go from the page to the host and back only. A failed call reports only its method name, never its parameters (error reports read console errors).

## What syncs today

The synced settings, listed in `SYNCED_SETTINGS` (`apps/firefox/shared/settings.ts`): engine, agent choices, sidebar side, Vim mode, extension quarantine, language, appearance and similar preferences. The agent engines' choices (Claude, Codex, « Votre modèle »: kind, model names, API address) sync, but each engine's Ollama address stays on each device: it names that machine's Ollama. A change of it alone puts nothing, and an arriving engine keeps this device's address. An older Ressac still applies the whole engine record, the sender's address included.

Spaces and what they hold, one record per item (`apps/firefox/core/sync/spaces.ts`), each with an `order` key so moving one item rewrites one record:
- `space`: its name, icon, aura and cookie profile id (never the agent's nor a site app's: another device's agent or `site-` profile is read as the default one).
- `folder`: its space, its name. Whether it is folded stays on each device.
- `pinned`: its space, address, title, icon (dropped above the favicon size cap), folder.
- `essential`: address, title, icon, site app id. Whether it stays loaded stays on each device.

Another device's pinned tabs and essentials hold only http or https addresses, or Ressac's own `ressac:` pages (drawn by the interface, never loaded): any other address (`javascript:`, `file:`, `chrome:`, `about:`, `data:`…) would load with the system principal, so the item is dropped and never installed. As for every field the sanitizer rewrites, the drop is never written back: the vault keeps the record, and a merge sends only what it added.

**Private spaces are never written**, nor their folders and pinned tabs: a space made private is deleted from the vault, and another device's records never overwrite a space that is private here. A device that already has its own spaces asks to merge them or replace them before the first link; « Remplacer » deletes this device's public spaces and essentials, after a confirmation. Tabs left open in them stay open.

Open tabs, one `tabs` record per device under its device id (`apps/firefox/chrome/store/sync-tabs.ts`): the address, title and space name of each web (http or https) tab of a public space, at most once a minute, and only once this device is linked to the vault: nothing goes out while the merge or replace choice waits. Tabs of private spaces, the agent's tabs and site apps' tabs are not published. Another device's list is read as untrusted: only http and https addresses, at most 200 entries, an address longer than 2,048 characters dropped (never cut), title and space name cut to 300 characters, and only from current members, before the command bar shows it under « Sur { device } ».

Agent conversations (`apps/firefox/core/sync/chats.ts`, `apps/firefox/host/sync-chats.ts`), only those of public spaces and only once this device is linked to the vault:
- `chat`: one header per conversation, record id = the conversation id. It holds the space, title, engine, profile, mode, last update and the device that wrote it.
- `chat-item`: one record per message, tool step or question card, record id `<conversation id>:<writer device id>:<item id>`, each with an `order` key. A device writes only its own items; it puts what changed, in batches of at most one every 5 seconds, and at once when a turn ends.
- What never goes: conversations of private spaces, the engine's memory and session ids, the window a conversation is open in, and the model. The text goes as the chat store holds it, already masked: the agent's text is the masked text, never the original.
- An item's text is cut at 64 Ki characters, with a marker saying so. The cut copy is what the vault holds. An item whose record id would exceed 256 characters is not synced.
- A deletion is final: deleting a conversation puts a tombstone for it and for its items, and no device installs or puts it again. A deletion made while this device is not linked waits in `<data dir>/chats/sync-deletes.ids` and goes out once it is, across restarts.
- The 30-day rule: a conversation older than 30 days is removed from a device when it starts. That removal writes a tombstone only when the vault's copy is also older than 30 days; a newer copy in the vault comes back instead.
- A space made private: its conversations are tombstoned in the vault, and the local copies stay. If the space turns public again, they go back out as fresh records. A tombstone this device wrote for that reason does not delete the local copy. The list of such conversations is kept in `<data dir>/chats/sync-hidden.ids`.
- A conversation whose last item came from another device is read-only here, with « Reprendre ici »: the next message goes to this device's engine with the transcript ahead of it, as one masked prefix. « En cours » on it is an estimate (the last item is recent or a tool step is unfinished), not a lock.

Browsing history (`apps/firefox/core/sync/history.ts`, `apps/firefox/host/sync-history.ts`), only the visits of public spaces and only once this device is linked to the vault:
- `visit`: one record per page and space this device visited, record id `<device id>:<h>`, where `h` is the first 32 hex characters of SHA-256 of the space id and address. It holds the address, space, title (cut as the local history cuts it), last visit and this device's visit count. A device writes only its own rows; it puts what changed at most once a minute.
- What never goes: the pages' kept text, the search vectors, the icons, the agent's own visits, private spaces and private rows, imported history, and addresses that are not http or https or are longer than 2,048 characters (never cut, the row is not synced).
- Another device's visits are read as untrusted: checked fields, only for a space that is public here, and none older than the history's retention (183 days, which also applies to them). They are kept apart from this device's rows and show in ⌘T, Historique and the agent's history search.
- `history-clear`: « Effacer l'historique » puts one record at once, with a random id, the start of the period (none for « Tout ») and the clearing device's time. Each device erases the same period from its own and the received history, once per clear, and the rows it erased of its own leave the vault as tombstones.
- A space made private or a purge takes this device's rows of it out of the vault (tombstones).

The home's Météo place and Flux feeds (`apps/firefox/host/sync-home-sources.ts`), only once this device is linked to the vault:
- `home-source`: one shared record per source, record id `meteo-ressac` (the place: name, region, country, latitude, longitude) or `flux` (the feed list: each feed's address and title). The engine's version decides the latest; a device puts its record after a change made here.
- At a first link, the vault's choice wins when it has one; otherwise this device's goes out (a source never chosen here puts nothing, so it erases no other device's choice).
- Another device's record is read as untrusted: a place within bounds, at most 20 feeds, each an http or https address without credentials and a title of at most 200 characters, each address once; anything else drops the whole record, which is left in the vault as it is (a link or refresh never overwrites it). Applied, it replaces the local choice in the settings file only (the old city's forecast goes), the source fetches again from this device, and it is never put back. A choice made here and not sent yet wins over an older one arriving.
- Removing the Flux widget from a home (« Retirer ») stays on that device: its feeds are neither put nor taken from the vault until a feed is added there again. A received record never puts a widget on the home.
- A choice made while the engine is still loading is kept (`<data dir>/home-sources-sync/state.json`) and goes out once the engine is ready, only to the vault this device was already linked to.
- What never goes: forecasts and articles (each device fetches its own), the Agenda and Mails caches and their mail content, the signed-in accounts, and where the widgets sit on the home.

Saved passwords (`apps/firefox/chrome/store/sync-logins.ts`), only once this device is linked to the vault, no merge choice waits, and its box « Mots de passe et passeport » (Réglages › Synchronisation) is ticked. The box is per device and never syncs. A device that starts syncing has it unchecked, and turning sync off unticks it; one that already synced before the box existed (0.1.40) has it ticked. Unchecked, nothing of these two kinds goes out from this device nor is applied here; the engine may still keep what other devices wrote, sealed in its state (see [Local state](#local-state)):
- `login`: one record per Firefox login, record id = the login's guid. It holds the origin, form action origin or HTTP realm, username, password, the field names, and the creation and password-change times. Firefox's login store is one for the whole app, so every login goes, whatever space saved it.
- On arrival, Firefox writes the login into its own store, encrypted with this device's key: each device re-encrypts what it receives. Another device's record is read as untrusted: http or https origins only (a form action origin may also be `javascript:`, which Firefox stores for forms sent by script), bounded lengths, exactly the expected fields; anything else is skipped and left in the vault as it is.
- A login form and an HTTP authentication for the same origin and username are two logins (the realm is part of the match). Two logins for the same origin, realm and username under different guids fold into one: the later password change wins, then the smaller guid.
- Deleting a login here tombstones it on every device, « Supprimer tous les identifiants » (Firefox's own button) included. A login missing from the vault is never a deletion: it is put again.
- What never goes: the calendar connections' entries (`CONNECTIONS_ORIGIN`), and any login while a primary password is set on this device (Réglages › Synchronisation says so). Nothing is read from or written to the store then. A primary password set or removed in Firefox's own dialogs is seen at once; one changed any other way is seen at the next sync change or restart.

The passport (`apps/firefox/chrome/store/sync-passport.ts`), only once this device is linked to the vault and no merge choice waits:
- `passport`: one record per entry, record id `<profile>:<entry id>`, for the passport of the default profile and of the profiles of public spaces only. It holds the entry as the passport file keeps it (type, value, variants, sites, how and when it was added).
- On arrival, the entry is written into this device's passport file, sealed with this device's passport key. Another device's record is read as untrusted, through the passport's own checks and limits, with no unknown field.
- Two entries with the same type and value under different ids fold into one, the same way on every device. On a link, the later change gives the value, sites and variants are joined.
- Deleting an entry tombstones it on every device, « Supprimer ce passeport » when deleting a space included (the whole passport of that profile). Moving entries to a profile that does not sync (used only by private spaces) removes them from the other devices.
- What never goes: passports of profiles used only by private spaces, the passport's form-bar preferences, and its key.

Site permissions (`apps/firefox/chrome/store/sync-permissions.ts`), only once this device is linked to the vault and no merge choice waits:
- `site-permission`: one record per decision, record id `<profile>|<origin>|<permission>`, holding only `{ value: "allow" | "deny" }`, for the default profile and the profiles of public spaces. Permissions: camera, microphone, notifications, location, DRM and MIDI. Not sealed: it holds no secret, but the vault (readable by every member) lists the sites you answered.
- On arrival, the decision is written into this device's permission file and Firefox's permission manager, in the profile's own container. Sync never creates a container: a profile whose container does not exist here yet (a space never opened on this device) waits, and its decisions land as soon as its first tab creates it. Another device's record is read as untrusted: an http or https origin only, a known permission, an id of at most 256 characters, exactly the `value` field; anything else is skipped and left in the vault.
- **Allow against deny, at a link, is deny on both devices**: when the two sides disagree and neither has seen the other (the first link, a new link), the refusal wins, the same way on every device. At worst a site asks again. After that, the latest decision wins, whichever it is, across restarts too: what each side last saw is kept in `<data dir>/sync-permissions.json` (origins and decisions, the vault id; no secret), and dropped when the link changes. A profile whose permission file is missing or unreadable at start drops its saved look: it merges as at a link, and never tombstones what the file held.
- « Oublier les autorisations de ce site » tombstones its decisions on every device; a profile removed here (its space deleted) tombstones the decisions it synced. A decision missing from the vault is never a deletion: it is put again.
- What never goes: `screen-share` and `open-app` (asked every time, never kept), site apps' profiles (`site-…`), profiles used only by private spaces, the agent's profile, site apps' trust (`site-grants.json`), and Firefox's permission manager itself (rebuilt from Ressac's decisions).

Never synced: the API keys you type for Claude, Codex or your own model (they stay in this device's key store; type them again on each device), paths, window sizes, shortcuts, the tips already seen (`hints`: an older Ressac would drop the ids it does not know), and whether the Labo is on (`lab`, this install only). The agent mode does sync, « workshop » included. Keys, history beyond the visits above and the open tabs' content (pages, cookies, form data) are not part of it.

## Known limits

What is open, its effect, and what you can do.

**Removal**

- **A removed device can write into the old generation until every device has moved.** A device that has not seen the new generation yet still reads it there, and may carry those records into the new generation when it moves (they keep their version). This is about integrity, not secrecy: the removed device never reads the new generation. You can: open Réglages › Synchronisation on each device after a removal, so each one moves soon, and check your settings.
- **A removed device can force a « Conflit » stall**, by opening a generation of its own that leaves out the device that removed it, or with one signed key file for an old level. The devices it reaches stop syncing; nothing is hijacked. You can: pair those devices again.
- **The cloud, or a removed device that can still write the folder, can hide or delete a new generation** from a device that has not seen it yet. That device then goes on writing in the old generation, which the removed device can read, and the others do not read it. You can: after removing a device, also take away its access to the cloud folder (sign it out of the account, stop the share), and check that each device's list no longer shows it.
- **Under cloud lag, an honest late device's automatic redo can still fork the line.** The other devices then show « Conflit ». Rare. You can: pair those devices again.
- **Old generation folders stay** in the cloud folder until compaction (planned). A removed device, or old recovery words, still open what was written in the generations they had.
- **Removing a device does not remove the devices it added.** You can: remove each device marked « Ajouté par » the removed one.
- **Three or more generations opened at the same time** are covered by the rules above but tested only in part.
- A device you remove and pair again comes back under a new id; its old entry stays in the list until you remove it (one more generation).
- Changes made on a device while it is joining are lost if the app restarts before the approval.

**Conversations**

- A conversation deleted on another device while it is hidden here (its space is private here) comes back when the space is public again: the delete is not seen. Delete it here too before that.
- Another device picks up a conversation this device put again after a hide only when that device restarts the app.
- « En cours » is an estimate from the last item and its age: a conversation that stopped on the other device can show it for a few minutes.
- A space made private while the app was not running is not noticed: its conversations stay in the vault.
- Text is masked before it is stored, so the vault holds what the chat store holds. The 64 Ki-character cut drops the rest of a very long item for good.
- A batch already being written when a space turns private can reach the vault briefly before its tombstones follow.
- A transcript from another device can contain that device's masked labels. This device's masking table may map the same label to a different value, so revealing one here can show the wrong value.

**History**

- A clear erases by the clearing device's clock, compared as is with the other devices' visit times: with clocks apart, a clear can miss or take a few minutes at the edge of its period.
- A row is cleared by its last visit: a page visited both inside and before the period is erased whole when its last visit is inside it, and kept whole when it is not.
- Synced pages have no kept text: ⌘T « Demander » never finds them, and search matches them by title and address only.
- Visit tombstones and clear records stay in the vault: they are not compacted yet.
- A device linking to a vault does not apply the clears made before it joined: its own older history stays.
- A clear made while this device is not linked to a vault stays on this device: it never goes to a vault linked later.

**Passwords and passport**

- Passwords saved in a private space sync too, once the box is ticked: Firefox keeps one login store for every space.
- A login deleted here while the box is unchecked comes back when it is ticked again, if the vault still holds it: delete it again.
- A login edit that only changes the username, made while sync is shut (not linked, a merge choice waiting), loses to the vault's copy at the next link check: dates decide, and Firefox moves `timePasswordChanged` only when the password changes.
- A lost seal key also drops the changes not sent yet. The next check puts them again from Firefox's store or the passport file: nothing is lost (tombstones are not sealed, so waiting deletions stay).
- A primary password changed outside Firefox's own dialogs is seen only at the next sync change or restart.
- A login deleted while a primary password is set comes back once the primary password is removed: delete it again.
- A passport delete made while sync is shut before the session's first look (just after launch while the engine is not ready, during the re-read after a lost seal key, a merge choice waiting) is undone by the next check: the vault's copy comes back. Nothing is lost; delete it again.
- « Supprimer tous les identifiants » removes the synced logins on every device. Firefox's « Réinitialiser le mot de passe principal » empties the store too, but its removals come while the store was locked at the bridge's last look: they are not sent, and the vault's logins come back on this device. The rare exception: a sync check running between the reset and the removals sees the store unlocked, and those removals then go to every device.

**Site permissions**

- A space's first tab creates its container and starts the sync of its decisions: a site that asks in that very instant may ask once more.
- A permission file that cannot be read (hand-edited) holds no decision for Ressac; sync fills it with the vault's decisions and overwrites it, as the next answer to a site would.
- « Oublier » made while sync is shut before this link's first look is undone by the next check: the vault's decisions come back. Forget the site again.

**Pairing**

- A joiner whose first chunk reaches its approver more than an hour after the approval must pair again.
- The cloud can show a false « Code refusé » (any pair file that does not open). Type the code again.
- A copy of a `join.json` planted under another id shows as a second request with the same name. It is harmless (it cannot open a wrap without the code), but approve only the request whose code you have. Fingerprints are not shown.
- Planted pair files make a joining device run scrypt (about a second, 128 MiB) once per folder and code. A slowdown only.
- A join cancelled in the pane takes its `join.json` back. One left by a device that quit or lost the folder before that stays listed. The name and platform it shows are cut to 64 characters.
- Any member can add devices, and a device a compromised member added stays until you remove it.

**The recovery key**

- **Whoever has the words can read everything synced**, offline, without any device noticing, as long as they can read the folder. The words are as strong as a device. Keep them offline.
- **After 7 days in which no other device ran, whoever has the words can remove every device and add their own**, with the stock app. That is the lost-everything case working as designed; the heartbeat above keeps it closed while one of your devices runs at least once a week.
- **After removing a device, or a recovered device you do not know, make new words.** A removed device kept `S`. If it can still write the folder, alone or with the cloud, it can plant a fake vault that a device recovering with your words would take. And a removal keeps the same recovery member, so whoever holds the words can recover again into the new generation.
- **The cloud can roll back a recovering device** by hiding the newest generations. The device then follows normally once they come back, if it is a member of them.
- A recovered device that arrives while the vault is changing (two generations of one level still syncing) may not move to the one that completes later. Recover again.
- The 7-day rule is client-side and can be faked: see above.
- A real recovered device that nobody confirms before another device opens a generation is left out. Recover again, or confirm it first.

**Integrity of the history**

- **There is no signature over a device's whole history.** Each chunk is signed, so nothing can be forged, but the cloud or a removed device can replace a member's old chunk with garbage, or hold back its newest chunks. A device that has not read past that point stops reading that device in that generation. Nothing false is accepted; sync between those two devices stops there.
- The keyring cap (3,800 characters) is set from Apple's source as remembered and was not tested on a Mac. If the real limit is lower, a keyring near the cap fails to save (refused, never truncated); today's keyrings are about a quarter of it.

## Not covered yet

- Compaction: dropping old generation folders and old chunks.
- Two devices creating a vault in the same empty folder at once.
- Other kinds of data.
