import { describe, expect, it } from 'vitest'
import { between, byOrder, orderKeys } from '../../core/sync/order'

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const pick = (chars: string) => chars[Math.floor(Math.random() * chars.length)]!
// Generated form: the last character is never "0", so every pair has room between.
const rand = () => Array.from({ length: Math.floor(Math.random() * 5) }, () => pick(ALPHABET)).join('') + pick(ALPHABET.slice(1))

describe('order keys', () => {
  it('between(null, null) is non-empty', () => expect(between(null, null).length).toBeGreaterThan(0))
  it('sorts strictly between random pairs', () => {
    for (let i = 0; i < 200; i++) {
      const [a, b] = [rand(), rand()].sort() as [string, string]
      if (a === b) continue
      const c = between(a, b)
      expect(a < c && c < b, `${a} ${c} ${b}`).toBe(true)
      const d = between(null, b)
      expect(d < b, `${d} ${b}`).toBe(true)
      expect(between(a, null) > a).toBe(true)
    }
  })
  it('throws when nothing fits', () => expect(() => between('b', 'a')).toThrow(RangeError))
  it('redraws a known key not in generated form', () => {
    const k = orderKeys(['x', 'y'], new Map([['x', 'a0'], ['y', 'b']]))
    expect(k.get('y')).toBe('b')
    expect(k.get('x')! < 'b').toBe(true)
  })
  it('gives increasing keys to a new list', () => {
    const k = orderKeys(['x', 'y', 'z'], new Map())
    expect(k.get('x')! < k.get('y')! && k.get('y')! < k.get('z')!).toBe(true)
  })
  it('moving one item changes one key', () => {
    const known = new Map([['x', '1'], ['y', '2'], ['z', '3']])
    const a = orderKeys(['z', 'x', 'y'], known)
    expect([...a].filter(([id, k]) => known.get(id) !== k).map(([id]) => id)).toEqual(['z'])
    expect(a.get('z')! < '1').toBe(true)
    const b = orderKeys(['x', 'z', 'y'], known)
    expect([...b].filter(([id, k]) => known.get(id) !== k)).toHaveLength(1)
    const ids = [...b.keys()]
    expect(ids.map((id) => b.get(id)!)).toEqual([...b.values()].sort())
  })
  it('byOrder breaks ties by id', () => {
    const items = [{ id: 'b', order: '1' }, { id: 'a', order: '1' }, { id: 'c', order: '0' }]
    expect(items.sort(byOrder).map((i) => i.id)).toEqual(['c', 'a', 'b'])
  })
})
