import { z } from "zod";

/** A record's Lamport version: counter, then device id to break ties. */
export type Version = { c: number; d: string };

/** One synced item. `del` is a tombstone; `data` is absent on it. */
export type SyncRecord = { kind: string; id: string; v: Version; del?: true; data?: unknown };

/** What the chrome hands `sync.put`: bounded, so a bad caller cannot grow the log without limit. */
export const SyncChangesSchema = z.array(z.object({ kind: z.string().max(64), id: z.string().max(256), del: z.literal(true).optional(), data: z.unknown().optional() })).max(1000);

/** `sync.put` params: with `ifAbsent`, a change whose item the vault already holds is skipped (a start-time resend must not overwrite). */
export const SyncPutSchema = z.object({ changes: SyncChangesSchema, ifAbsent: z.boolean().optional() });
