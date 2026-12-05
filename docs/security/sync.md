# Sync between your devices (the vault)

Part of [Ressac's security documentation](README.md).

Ressac can keep some of your data the same on several devices through a folder you choose, usually one a cloud provider already syncs (iCloud Drive, Dropbox, a NAS). Ressac talks to no server of its own for this: it writes encrypted files into that folder and reads the other devices' files from it. This page covers the vault core. What it syncs today is only the [synced settings](#what-syncs-today).

## What the folder holds

Everything sits in `<chosen folder>/Ressac Sync`, so it never mixes with your own files.

- `vault.json`: the format (`1`), the `vaultId` and `minWriter` (the oldest Ressac allowed to write). No secret.
- `devices/<deviceId>/<seq, 8 digits>.chunk`: one encrypted chunk per batch of changes.

**Each device writes only its own folder** and never edits or deletes a chunk, its own or another's. Two devices therefore never write the same file, and the cloud provider has no conflict to resolve.

## How a chunk is sealed

- AES-256-GCM, a random 12-byte nonce, a 16-byte tag. The file is `nonce ‖ ciphertext ‖ tag`.
- The authenticated data is `${vaultId}/${deviceId}/${seq}`. A chunk copied into another vault, another device's folder or another position fails to open.
- Written to a dot-named temporary file, `fsync`ed, then renamed. A reader never sees a half file, and a crash leaves no empty chunk.
- A chunk that does not open (wrong key, tampering, a file still syncing, a cloud placeholder) stops the reading of **that device** at that chunk, and the next pass tries it again. A missing number in the sequence stops it the same way. Records after it are not read out of order.
- Nothing from a chunk that fails to open is applied. Records that do open are checked for shape before use.

## The key

- 32 random bytes made when the vault is created.
- Kept only in the OS key store: the macOS keychain (service `ressac-sync-vault`), or, where there is none, a secret sealed through the OS key store in `<data dir>/secrets`, readable by this user only.
- Stored as `<vaultId>:<base64>`. A key is used only for the vault whose id prefixes it, so a key can never seal chunks for another vault.
- Never in the folder, never in `state.json`, never in a log.
- « Désactiver » forgets the key and the local state. The folder is left as it is.

**A second device cannot join by itself today.** Opening a vault whose key is not in this device's key store gives « pairing needed »: it reads and writes nothing. The only way in for now is to have the same key in that device's key store.

## Order without a clock

A record's version is a Lamport counter plus the device id. A higher counter wins; on a tie, the greater device id wins, so every pair of versions has one winner on every device. A local write takes a counter above everything the device has written or seen. **No wall clock is read**, so a device with a wrong date cannot overwrite newer data, and the order does not depend on the cloud's file times.

## Local state

`<data dir>/sync/state.json` holds the vault id, this device's id, its counter and next chunk number, a cursor per other device, and the records it knows (their versions and values). It is **plaintext on this device's disk**, with the same trust as the rest of the profile: whoever can read your profile folder can read it. Encryption protects what leaves the device, not the device itself.

## What the cloud provider sees

File names (so the device ids and the number of chunks), sizes, modification times, and so the number of devices and how often you change something. Not the content: the settings values and their names are inside the encrypted chunks.

## Other guards

- **No echo.** Records that arrive from another device are applied without being sent back out.
- **Unknown fields are kept.** If a newer Ressac adds a field to a record, an older one that rewrites it keeps that field.
- **`minWriter`.** A Ressac older than the vault's `minWriter` neither writes nor sends anything: it shows « update needed ». A `minWriter` that is not a plain dotted number counts as newer.
- **A resend at start never overwrites** (`ifAbsent`): what the vault already holds, perhaps another device's newer choice, is kept.
- **An unreadable `vault.json` is never replaced** by a new vault.
- Changes handed to the host are bounded (at most 1000 per call, short kind and id).

## What syncs today

Only the synced settings, listed in `SYNCED_SETTINGS` (`apps/firefox/shared/settings.ts`): engine, agent choices, hints, sidebar side, Vim mode, extension quarantine, language, appearance and similar preferences.

Never synced: paths, window sizes, shortcuts, the Labo level and its settings. Passwords, the passport and keys are not part of it.

## Not covered yet

- Pairing a new device by code, with reauthentication.
- The vault's device list.
- Key rotation when a device is removed. Until then, a removed device that still has the key can read what stays in the folder.
- A recovery key.
- Other kinds of data.
