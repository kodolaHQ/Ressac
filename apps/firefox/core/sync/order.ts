// Order keys: each synced item carries a string position, so moving one item rewrites one record.
// Keys are compared with `<` (code-unit order), so the alphabet is in ascending code-unit order.
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const LOW = '0'

const digit = (c: string | undefined): number => (c === undefined ? 0 : ALPHABET.indexOf(c))

/** A key strictly between `a` and `b` (null = open end). Throws a RangeError when a >= b or nothing fits. */
export function between(a: string | null, b: string | null): string {
  a ??= ''
  // Nothing fits between "a" and "a0": generated keys never end in "0", so this only meets foreign keys.
  if (b !== null && (!(a < b) || (b.startsWith(a) && /^0+$/.test(b.slice(a.length))))) {
    throw new RangeError(`no order key between "${a}" and "${b}"`)
  }
  return mid(a, b)
}

function mid(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0
    while ((a[n] ?? LOW) === b[n]) n++
    if (n > 0) return b.slice(0, n) + mid(a.slice(n), b.slice(n))
  }
  const da = digit(a[0])
  const db = b === null ? ALPHABET.length : digit(b[0])
  if (db - da > 1) return ALPHABET[(da + db) >> 1]!
  if (b !== null && b.length > 1) return b[0]!
  return ALPHABET[da]! + mid(a.slice(1), null)
}

/** A key per id in list order. Keeps the known keys of the longest increasing run, draws new keys for the rest. */
export function orderKeys(ids: string[], known: ReadonlyMap<string, string>): Map<string, string> {
  // Foreign known keys (not in the generated form) count as missing. Longest strictly increasing subsequence of known keys (patience sorting, O(n log n)).
  const isOurs = (k: string | undefined): k is string => k !== undefined && /^[0-9A-Za-z]*[1-9A-Za-z]$/.test(k)
  const tails: number[] = [] // index in ids of the smallest tail for each length
  const prev: number[] = new Array(ids.length).fill(-1)
  ids.forEach((id, i) => {
    const key = known.get(id)
    if (!isOurs(key)) return
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (known.get(ids[tails[m]!]!)! < key) lo = m + 1
      else hi = m
    }
    prev[i] = lo > 0 ? tails[lo - 1]! : -1
    tails[lo] = i
  })
  const kept = new Set<number>()
  for (let i = tails.length ? tails[tails.length - 1]! : -1; i >= 0; i = prev[i]!) kept.add(i)

  const keys = new Map<string, string>()
  let last: string | null = null
  ids.forEach((id, i) => {
    if (kept.has(i)) {
      last = known.get(id)!
    } else {
      let next: string | null = null
      for (let j = i + 1; j < ids.length && next === null; j++) if (kept.has(j)) next = known.get(ids[j]!)!
      last = between(last, next)
    }
    keys.set(id, last)
  })
  return keys
}

export const byOrder = (a: { id: string; order: string }, b: { id: string; order: string }): number =>
  a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
