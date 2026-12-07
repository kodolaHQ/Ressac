import { z } from "zod";

/** A record's Lamport version: counter, then device id to break ties. */
export type Version = { c: number; d: string };

/** One synced item. `del` is a tombstone; `data` is absent on it. */
export type SyncRecord = { kind: string; id: string; v: Version; del?: true; data?: unknown };

/** Kinds whose data the engine keeps sealed with a local key in state.json (saved passwords, the passport). */
export const SEALED_KINDS = ["login", "passport"] as const;

/** The most changes one `sync.put` takes. */
export const SYNC_PUT_MAX = 1000;
/** What the chrome hands `sync.put`: bounded, so a bad caller cannot grow the log without limit. */
export const SyncChangesSchema = z.array(z.object({ kind: z.string().max(64).regex(/^[^/]*$/), id: z.string().max(256), del: z.literal(true).optional(), data: z.unknown().optional() })).max(SYNC_PUT_MAX);

/** `sync.put` in batches the host accepts; a refused one (`{ ok: false }`) throws as a failed request does. */
export async function putInBatches(request: (method: string, params?: unknown) => Promise<unknown>, changes: unknown[]): Promise<void> {
  for (let i = 0; i < changes.length; i += SYNC_PUT_MAX) {
    const r = await request("sync.put", { changes: changes.slice(i, i + SYNC_PUT_MAX) });
    if ((r as { ok?: unknown } | null)?.ok === false) throw new Error("sync.put refused");
  }
}

/** `sync.records` params: the kinds to list. */
export const SyncRecordsSchema = z.object({ kinds: z.array(SyncChangesSchema.element.shape.kind).min(1).max(8) });

/** `sync.put` params: with `ifAbsent`, a change whose item the vault already holds is skipped (a start-time resend must not overwrite). */
export const SyncPutSchema = z.object({ changes: SyncChangesSchema, ifAbsent: z.boolean().optional() });

/** A device of the vault, from its `device` record plus the newest mtime among its chunks. `confirmed` is false for a recovery join no other device has confirmed; `by` is the approver of a paired device. */
export type SyncDevice = { id: string; name: string; platform: string; self: boolean; joined: "creator" | "pairing" | "recovery"; by?: string; confirmed: boolean; lastActive: number | null };

/** Params of the sync RPCs that name a folder, a device, an approval or the recovery words. */
export const SyncFolderSchema = z.object({ folder: z.string().min(1).max(4096) });
export const SyncDeviceSchema = z.object({ deviceId: z.string().min(1).max(256) });
export const SyncApproveSchema = SyncDeviceSchema.extend({ code: z.string().max(64) });
export const SyncRecoverSchema = SyncFolderSchema.extend({ words: z.array(z.string().max(32)).length(24) });

/** What the engine says of this device's sync (host/sync/engine.ts). `joining` holds the pairing code: shown to the user, never logged. */
export type SyncStatus =
  | { kind: "off" }
  /** `recovery`: the vault has recovery words (this device may have made them or not). */
  | { kind: "on"; folder: string; recovery?: true }
  /** No usable key for this vault: never paired, or left out of the generation the vault moved to. */
  | { kind: "pairing-needed"; folder: string }
  | { kind: "joining"; folder: string; code: string; refused?: true }
  /** Joined with the code, but the device that approved it has not vouched for it yet: the others do not read it. */
  | { kind: "waiting"; folder: string }
  | { kind: "update-needed"; folder: string; min: string }
  /** `folder`: re-pairing there is the way out (a conflict, or a join the keychain refused). `conflict`: the message is the conflict's, said in the shown language. */
  | { kind: "error"; message: string; folder?: string; conflict?: true };
