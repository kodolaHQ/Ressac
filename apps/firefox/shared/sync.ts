import { z } from "zod";

/** A record's Lamport version: counter, then device id to break ties. */
export type Version = { c: number; d: string };

/** One synced item. `del` is a tombstone; `data` is absent on it. */
export type SyncRecord = { kind: string; id: string; v: Version; del?: true; data?: unknown };

/** What the chrome hands `sync.put`: bounded, so a bad caller cannot grow the log without limit. */
export const SyncChangesSchema = z.array(z.object({ kind: z.string().max(64).regex(/^[^/]*$/), id: z.string().max(256), del: z.literal(true).optional(), data: z.unknown().optional() })).max(1000);

/** `sync.put` params: with `ifAbsent`, a change whose item the vault already holds is skipped (a start-time resend must not overwrite). */
export const SyncPutSchema = z.object({ changes: SyncChangesSchema, ifAbsent: z.boolean().optional() });

/** A device of the vault, from its `device` record plus the newest mtime among its chunks. `confirmed` is false for a recovery join no other device has confirmed. */
export type SyncDevice = { id: string; name: string; platform: string; self: boolean; joined: "creator" | "pairing" | "recovery"; confirmed: boolean; lastActive: number | null };

/** Params of the sync RPCs that name a folder, a device, an approval or the recovery words. */
export const SyncFolderSchema = z.object({ folder: z.string().min(1).max(4096) });
export const SyncDeviceSchema = z.object({ deviceId: z.string().min(1).max(256) });
export const SyncApproveSchema = SyncDeviceSchema.extend({ code: z.string().max(64) });
export const SyncRecoverSchema = SyncFolderSchema.extend({ words: z.array(z.string().max(32)).length(24) });
