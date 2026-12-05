/** A record's Lamport version: counter, then device id to break ties. */
export type Version = { c: number; d: string };

/** One synced item. `del` is a tombstone; `data` is absent on it. */
export type SyncRecord = { kind: string; id: string; v: Version; del?: true; data?: unknown };
