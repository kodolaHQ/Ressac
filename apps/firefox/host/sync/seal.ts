import { SEALED_KINDS } from "../../shared/sync.ts";
import type { Version } from "../../shared/sync.ts";
import { open, seal } from "./crypto.ts";

/** What of state.json is sealed: the data of `SEALED_KINDS` entries, in `known` and in `pending`. */
export type SealedFile = {
  known: Record<string, { v: Version; del?: true; data?: unknown; sealed?: string }>;
  pending?: { kind: string; id: string; data?: unknown; sealed?: string }[];
};

const sealedKind = (kind: string) => (SEALED_KINDS as readonly string[]).includes(kind);

/** `x` with its data sealed under `key` (aad: the item's place), or `sealed: ""` without a key: the data never goes to disk in clear. */
const sealOne = <X extends { data?: unknown; sealed?: string }>(x: X, item: string, key: Buffer | null): X => {
  if (x.data === undefined) return x;
  const { data, ...rest } = x;
  return { ...rest, sealed: key ? seal(key, Buffer.from(JSON.stringify(data)), item).toString("base64") : "" } as X;
};

/** A copy of `s` whose sealed-kind entries hold their data sealed. */
export function sealEntries<T extends SealedFile>(s: T, key: Buffer | null): T {
  return {
    ...s,
    known: Object.fromEntries(Object.entries(s.known).map(([item, x]) => [item, sealedKind(item.slice(0, item.indexOf("/"))) ? sealOne(x, item, key) : x])),
    ...(s.pending ? { pending: s.pending.map((c) => (sealedKind(c.kind) ? sealOne(c, `${c.kind}/${c.id}`, key) : c)) } : {}),
  };
}

/** The data of `x.sealed`, or undefined when it does not open (no key, another key, another item, `""`). */
const openOne = (x: { sealed?: string }, item: string, key: Buffer | null): { data: unknown } | undefined => {
  const plain = key && x.sealed ? open(key, Buffer.from(x.sealed, "base64"), item) : null;
  if (!plain) return undefined;
  try { return { data: JSON.parse(plain.toString()) }; } catch { return undefined; }
};

/** Opens the sealed entries of `s` in place; one that does not open is dropped. True when any was dropped. */
export function openEntries(s: SealedFile, key: Buffer | null): boolean {
  let dropped = false;
  for (const [item, x] of Object.entries(s.known)) {
    if (typeof x?.sealed !== "string") continue;
    const got = openOne(x, item, key);
    delete x.sealed;
    if (got) x.data = got.data;
    else { delete s.known[item]; dropped = true; }
  }
  if (Array.isArray(s.pending)) {
    s.pending = s.pending.filter((c) => {
      if (typeof c?.sealed !== "string") return true;
      const got = openOne(c, `${c.kind}/${c.id}`, key);
      delete c.sealed;
      if (got) c.data = got.data;
      else dropped = true;
      return !!got;
    });
  }
  return dropped;
}
