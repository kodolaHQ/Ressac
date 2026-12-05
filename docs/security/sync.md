# Sync between your devices (the vault)

Part of [Ressac's security documentation](README.md).

Ressac can keep some of your data the same on several devices through a folder you choose, usually one a cloud provider already syncs (iCloud Drive, Dropbox, a NAS). Ressac talks to no server of its own for this: it writes encrypted files into that folder and reads the other devices' files from it. This page covers the vault core. What it syncs today is only the [synced settings](#what-syncs-today).

## What the folder holds

Everything sits in `<chosen folder>/Ressac Sync`, so it never mixes with your own files: `vault.json` (format, `vaultId`, `minWriter`; no secret; written like a chunk, `fsync`ed then renamed, so a power cut never leaves an empty header) and `devices/<deviceId>/<seq, 8 digits>.chunk`.

**Each device writes only its own `devices/<id>/` folder**, and never edits or deletes a chunk. The one exception is `vault.json`, written once by the device that creates the vault. Two devices creating a vault in the same empty folder at once is not handled yet: one of them ends on « pairing needed ». The same goes for any device whose `vault.json` was replaced by another vault's (the folder recreated): it writes nothing there, since nobody could open its chunks.

## How a chunk is sealed

- AES-256-GCM, a random 12-byte nonce, a 16-byte tag. The file is `nonce ‖ ciphertext ‖ tag`.
- The authenticated data is `${vaultId}/${deviceId}/${seq}`. A chunk copied into another vault, another device's folder or another position fails to open.
- Written to a dot-named temporary file, `fsync`ed, then renamed. A reader never sees a half file, and a crash leaves no empty chunk.
- A chunk that does not open (wrong key, tampering, a file still syncing, a cloud placeholder) stops the reading of **that device** at that chunk, and the next pass tries it again. A missing number in the sequence stops it the same way. Records after it are not read out of order.
- Nothing from a chunk that fails to open is applied. Records that do open are checked for shape before use.

## The key

- 32 random bytes made when the vault is created, stored as `<vaultId>:<base64>`. A key is used only for the vault whose id prefixes it, so it can never seal chunks for another vault.
- **macOS:** the keychain (service `ressac-sync-vault`).
- **Linux and Windows:** a file in `<data dir>/secrets`, readable by this user only, sealed by Gecko's `nsIOSKeyStore`. That store uses the system's secret store (libsecret, Credential Manager) when there is one. Where there is none, Gecko keeps the sealing key in the profile's NSS database, a weaker protection: whoever can read the profile can unseal it.
- Never in the folder, never in `state.json`, never in a log.
- « Désactiver » forgets the key and the local state, and leaves the folder as it is.
- A key the store could not read at start (a keyring still locked at login) is asked again at each pass.

**There is no way yet for a second device to join.** A device that opens a vault whose key it does not hold shows « pairing needed » and reads and writes nothing. That includes this device after « Désactiver » then re-enabling the same folder. Plan 2 adds pairing.

## Order without a clock

A record's version is a Lamport counter plus the device id. A higher counter wins; on a tie, the greater device id wins, so every pair of versions has one winner on every device. A local write takes a counter above everything the device has written or seen. **No wall clock is read**, so a device with a wrong date cannot overwrite newer data, and the order does not depend on the cloud's file times.

## Local state

`<data dir>/sync/state.json` holds the vault id, this device's id, its counter and next chunk number, a cursor per other device, the records it knows (their versions and values), and the changes still waiting to be sent. It is **plaintext on this device's disk**, with the same trust as the rest of the profile: whoever can read your profile folder can read it. Encryption protects what leaves the device, not the device itself.

## What the cloud provider sees

File names (so the device ids and the number of chunks), sizes, modification times, and so the number of devices and how often you change something. Not the content: the settings values and their names are inside the encrypted chunks.

## Other guards

- Records from another device are applied without being sent back out (no echo).
- A field this Ressac does not know is kept when it rewrites a record.
- `minWriter` is the oldest Ressac that can write this vault format (0.1.40 for format 1), not the creator's version: it moves only when the format changes, so an older but compatible device keeps syncing. A Ressac older than it neither reads nor writes, and moves no cursor: « update needed ».
- A change the vault refuses (`vault.json` missing or unreadable, « update needed ») or whose chunk fails to write is kept in `state.json` (`pending`, last change per item wins) and sent on the next pass that finds the vault usable. A device that cannot write still reads the others. After « pairing needed » (a replaced `vault.json`), pairing again starts from a fresh state and these changes are dropped.
- A resend at start (`ifAbsent`) never overwrites what this device has already read from the vault, such as another device's newer choice.
- An unreadable `vault.json` is never replaced by a new vault.

## What syncs today

Only the synced settings, listed in `SYNCED_SETTINGS` (`apps/firefox/shared/settings.ts`): engine, agent choices, sidebar side, Vim mode, extension quarantine, language, appearance and similar preferences.

Never synced: paths, window sizes, shortcuts, the tips already seen (`hints`: an older Ressac would drop the ids it does not know), and whether the Labo is on (`lab`, this install only). The agent mode does sync, « workshop » included. Passwords, the passport and keys are not part of it.

## Not covered yet

- Pairing a new device by code, with reauthentication.
- The vault's device list.
- Key rotation when a device is removed. Until then, a removed device that still has the key can read what stays in the folder.
- A recovery key.
- Other kinds of data.
