import { expect, expectTypeOf, test } from 'vitest'
import { finite, type Pattern, patternOf, patterns, type Search, sequencesOf } from './index.ts'

test('patterns visit each sequence once up to renaming, shortest first then lexicographically', () => {
  for (const maxDistinct of [1, 2, 3, 4]) {
    const labels = Array.from({ length: maxDistinct }, (_, i) => i)
    const rows = [...sequencesOf(finite(...labels)).through(5)]
    const expected = rows.filter((row) => [...new Set(row)].every((label, i) => label === i))
    const search = patterns({ maxDistinct })
    const all = search.through(5)
    expectTypeOf(all).toEqualTypeOf<Search<number[]>>()
    expect(all.count()).toBe(BigInt(expected.length))
    expect([...all]).toEqual(expected)
    expect(all.count()).toBe(BigInt(expected.length))

    const longest = expected.filter((row) => row.length === 5)
    const exact = search.ofLength(5)
    expectTypeOf(exact).toEqualTypeOf<Search<number[]>>()
    expect(exact.count()).toBe(BigInt(longest.length))
    expect([...exact]).toEqual(longest)
  }
})

test('the empty pattern needs no names', () => {
  const empty = patterns({ maxDistinct: Number.MAX_SAFE_INTEGER }).ofLength(0)
  expect(empty.count()).toBe(1n)
  expect([...empty]).toEqual([[]])
  const pattern = patternOf([])
  expect(pattern.width).toBe(0)
  expect(pattern.fill([])).toEqual([])
})

test('counts stay exact beyond safe integers without visiting every pattern', () => {
  // Each pattern has six renamings over three labels, except the constant pattern with three.
  expect(patterns({ maxDistinct: 3 }).ofLength(40).count()).toBe((3n ** 40n + 3n) / 6n)
  expect(patterns({ maxDistinct: 1 }).through(Number.MAX_SAFE_INTEGER).count()).toBe(2n ** 53n)
})

test('patterns reject invalid caps and lengths', () => {
  expect(() => patterns({ maxDistinct: 0 })).toThrow(RangeError)
  const search = patterns({ maxDistinct: 2 })
  for (const n of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => patterns({ maxDistinct: n })).toThrow(RangeError)
    expect(() => search.through(n).next()).toThrow(RangeError)
    expect(() => search.ofLength(n).count()).toThrow(RangeError)
  }
})

test('patternOf snapshots first occurrences using Map equality', () => {
  const key = {}
  const input = [key, NaN, {}, -0, NaN, 0, key]
  const pattern = patternOf(input)
  input.length = 0
  expectTypeOf(pattern).toEqualTypeOf<Pattern>()
  expect(pattern.slots).toEqual([0, 1, 2, 3, 1, 3, 0])
  expect(pattern.width).toBe(4)
  const filled = pattern.fill(['a', 'b', 'c', 'd'])
  expectTypeOf(filled).toEqualTypeOf<string[]>()
  expect(filled).toEqual(['a', 'b', 'c', 'd', 'b', 'd', 'a'])
})

test('fill requires one distinct name per label and preserves object identity', () => {
  const { fill } = patternOf([undefined, 1, undefined])
  const a = {}
  const b = {}
  const filled = fill([a, b])
  expect(filled[0]).toBe(a)
  expect(filled[1]).toBe(b)
  expect(filled[2]).toBe(a)
  for (const names of [[1], [1, 2, 3], [NaN, NaN], [-0, 0], [a, a]]) {
    expect(() => fill(names)).toThrow(RangeError)
  }
  expect(fill([undefined, 1])).toStrictEqual([undefined, 1, undefined])
  expect(() => fill(new Array(2))).toThrow(TypeError)
  expect(() => patternOf(new Array(1))).toThrow(TypeError)
})
