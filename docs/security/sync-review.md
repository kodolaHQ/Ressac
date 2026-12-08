# Reviewing the sync protocol

Part of [Ressac's security documentation](README.md).

Ressac's sync is labelled « Expérimental » in the app until someone outside the project has reviewed it. This page is the brief for that review: what to read, what to try to break, where the code is and how to run its tests. The protocol itself is described in [sync.md](sync.md); read it first; this page does not repeat it.

## The question

Can anyone who is not a member of the vault (the cloud provider, a removed device, a joining device without the code, someone holding the recovery words) do more than [sync.md](sync.md) says they can? And does the code do what that page says?

## Claims to try to break

Each claim, the section of [sync.md](sync.md) that states it, and where it lives.

1. **The folder is opaque.** Whoever can read and change the folder learns only what « What the cloud provider sees » lists. *Sealing:* `host/sync/crypto.ts`, `host/sync/log.ts`.
2. **No record without a member behind it.** A chunk is signed by its writer's pinned Ed25519 key, checked before decryption when the writer is pinned (a joining device's first chunk carries its own key, so it is opened first), and bound by its authenticated data to its vault, generation, device folder and position: copied, moved, replayed or reordered, it does not open. *How a chunk is sealed and signed:* `host/sync/log.ts`, `host/sync/wrap.ts`.
3. **Pairing needs the code.** Without B's 60-bit code, the cloud cannot open the pair file, get a key of its own accepted, get vouched, or redirect a pairing to another approver. Guessing the code offline costs one scrypt (N = 2^17) per try. *Pairing a new device:* `host/sync/code.ts`, `host/sync/wrap.ts`, pairing in `host/sync/engine.ts`.
4. **A removed device is out.** It holds no key of any generation opened after its removal, and it cannot plant a key file (each one is salted with the previous generation's key). *Removing a device:* `host/sync/wrap.ts`, generations in `host/sync/engine.ts`.
5. **Forks converge.** Two generations opened at once end with every honest device on the same one; a removal is not lost to the race; a removed device cannot keep a key through devices it added. *Two generations opened at once:* `host/sync/engine.ts`, tests in `test/sync/generations.test.ts`.
6. **The recovery words are watched.** The words open everything by design. With the stock app, an unconfirmed recovered device cannot remove a device, make new words or approve a pairing while another member has written in the last 7 days, can never confirm another device, and the members set its vouches aside. *The recovery key:* `host/sync/bip39.ts`, recovery in `host/sync/engine.ts`, tests in `test/sync/recovery.test.ts`.
7. **No clock orders anything.** A record wins on its Lamport counter, then device id; a device with a wrong date cannot overwrite newer data. *Order without a clock:* `host/sync/version.ts`.
8. **Keys stay in the system's key store.** The keyring is never in the folder, in `state.json` or in a log; saved passwords and passport entries are sealed in `state.json`. *The keys each device holds, Local state:* `host/sync/engine.ts`, `host/sync/seal.ts`, `host/keychain.ts`.

## Open questions we would like an answer to

- **Hostile files.** Every file read from the folder must be a regular file under a cap (256 MiB for a chunk, 1 MiB for the others; see « Other guards »). Is there another way for a folder to do more than stop sync: exhaust memory, freeze a pass, fill the disk?
- **Crashes.** Creating and joining a vault write the state file before the keyring; entering a new generation writes the keyring first. Does every crash between the two leave a device that resumes, or one that shows « pairing needed », never one that holds a key the others think it lost?
- **Parsing.** Records are checked for shape after they open, and `join.json` (written by an unknown device) before. Is there a field that reaches the browser state unchecked?
- **Primitives and their use.** Everything comes from Node's `node:crypto` (AES-256-GCM, X25519, Ed25519, HKDF-SHA256, scrypt, HMAC-SHA256, SHA-256); no third-party crypto library. Are nonces, salts, `info` strings and authenticated data chosen so that no two contexts can be confused?

## Out of scope

- The device itself: whoever can read the profile folder and the system's key store has what that device has (*Local state*).
- What [Known limits](sync.md#known-limits) already lists, such as the cloud deleting, delaying or rolling back files, and a patched Ressac skipping the 7-day rule. A way to turn one of them into more than it says there is in scope.
- The browser engine (Firefox/Gecko) and the operating system's key stores.

## The code

All paths are under `apps/firefox/`.

| File | What it does |
|---|---|
| `host/sync/engine.ts` | The engine: vault creation, pairing, generations, forks, recovery, reading and writing passes, local state. |
| `host/sync/log.ts` | Writing and reading a device's chunks: seal, sign, verify, order. |
| `host/sync/crypto.ts` | AES-256-GCM seal and open. |
| `host/sync/wrap.ts` | X25519 wraps (pairing payload, key files), Ed25519 signatures. |
| `host/sync/code.ts` | The pairing code, its scrypt stretch, the vouch proof. |
| `host/sync/bip39.ts` | The 24 recovery words. |
| `host/sync/seal.ts` | Sealing secret records in `state.json`. |
| `host/sync/version.ts` | Lamport versions. |
| `chrome/store/sync-*.ts` | The browser side: what goes into the vault and how arriving records are applied. |

## Running the tests

From `apps/firefox`, after `corepack pnpm install`:

```sh
corepack pnpm exec vitest run test/sync
```

About 400 tests, a few minutes. The engine tests (`engine`, `pairing`, `generations`, `recovery`) run several devices against one temporary folder, so they read as attack scenarios. `test/sync/harness.ts` builds them. The end-to-end tests (`e2e/sync-*.e2e.ts`) need a built browser and are not needed for this review.

## Reporting

Report privately, as [SECURITY.md](../../SECURITY.md) says. A failure scenario (who does what to which file, and what a member then accepts or reveals) is the most useful form.
