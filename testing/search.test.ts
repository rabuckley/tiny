import { expect, test } from 'vitest'
import { finite, sequences, sequencesBy, sequencesOf, unit } from './index.ts'

const bits = sequencesOf(finite(0, 1))

test('lookups and slices follow iteration order, including repeated examples', () => {
  const keys = sequencesOf(finite('a', 'b', 'a'))
  const edits = sequencesBy({ key: finite('a', 'b'), stop: finite('.'), count: finite(1, 2, 3) })
  for (const search of [
    keys.through(2),
    keys.ofLength(2),
    keys.ofLength(0),
    sequencesOf(finite('a')).through(3),
    edits.shape(['key', 'stop', 'count', 'key']).examples(),
    edits.shape([]).examples(),
  ]) {
    const expected = [...search]
    for (const [i, row] of expected.entries()) {
      expect(search.at(BigInt(i))).toStrictEqual(row)
      const suffix = search.slice(BigInt(i), search.count())
      expect([...suffix]).toStrictEqual(expected.slice(i))
    }
    const empty = search.slice(search.count(), search.count())
    expect(empty.count()).toBe(0n)
    expect([...empty]).toEqual([])
    expect(() => search.at(search.count())).toThrow(RangeError)
  }
})

test('indexed shapes keep their kinds and example choices', () => {
  const edits = sequences({ clear: unit, insert: finite('a', 'b') })
  for (const search of [edits.shapesThrough(2), edits.shapesOfLength(2)]) {
    const shapes = [...search]
    const suffix = search.slice(1n, search.count())
    expect(suffix.count()).toBe(search.count() - 1n)
    expect([...suffix].map((shape) => shape.kinds)).toEqual(
      shapes.slice(1).map((shape) => shape.kinds),
    )
    for (const [i, shape] of shapes.entries()) {
      const found = search.at(BigInt(i))
      expect(found.kinds).toEqual(shape.kinds)
      expect([...found.examples()]).toStrictEqual([...shape.examples()])
    }
  }
})

test('slices and lookups use absolute positions and leave each iterator independent', () => {
  const search = bits.through(2)
  expect(search.next().value).toEqual([])
  const slice = search.slice(1n, 4n)
  expect(slice.next().value).toEqual([0])
  expect(search.at(0n)).toEqual([])
  const again = search.slice(1n, 4n)
  expect([...again]).toEqual([[0], [1], [0, 0]])
  expect(search.next().value).toEqual([0])
  expect([...slice]).toEqual([[1], [0, 0]])
  expect(slice.count()).toBe(3n)
  expect(search.count()).toBe(7n)
})

test('indexed cases give fresh steps while preserving payload identity', () => {
  const value = { id: 1 }
  const edits = sequences({ put: finite(value) })
  for (const search of [edits.ofLength(2), edits.shape(['put', 'put']).examples()]) {
    const steps = [search.at(0n), search.at(0n), ...search.slice(0n, 1n), ...search].flat()
    expect(new Set(steps).size).toBe(8)
    for (const step of steps) expect(step.value).toBe(value)
  }
})

test('a slice can cross a length boundary beyond safe integers without counting the whole search', () => {
  const search = bits.through(Number.MAX_SAFE_INTEGER)
  const first = 2n ** 60n - 1n
  const zeros = new Array<number>(60).fill(0)
  expect(search.at(first)).toEqual(zeros)
  const boundary = search.slice(first - 1n, first + 1n)
  expect([...boundary]).toEqual([new Array<number>(59).fill(1), zeros])
  const prefix = search.slice(0n, first)
  expect(prefix.count()).toBe(first)
  expect(prefix.next().value).toEqual([])
})

test('a fixed shape can jump straight to the last two combinations', () => {
  const digits = sequencesBy({ bit: finite(0, 1), trit: finite(0, 1, 2) })
  const shape = digits.shape([...new Array<'bit'>(60).fill('bit'), 'trit'])
  const search = shape.examples()
  const end = 3n * 2n ** 60n
  const prefix = new Array<number>(60).fill(1)
  expect(search.at(end - 1n)).toEqual([...prefix, 2])
  const last = search.slice(end - 2n, end)
  expect([...last]).toEqual([
    [...prefix, 1],
    [...prefix, 2],
  ])
})

test('slice bounds can be checked without materialising even one case', () => {
  const search = bits.ofLength(Number.MAX_SAFE_INTEGER)
  expect(search.slice(1n, 3n).count()).toBe(2n)
  const empty = search.slice(1n, 1n)
  expect([...empty]).toEqual([])
})

test('invalid positions and ranges fail immediately', () => {
  const search = bits.ofLength(1)
  expect(() => search.at(-1n)).toThrow(RangeError)
  expect(() => search.slice(-1n, 1n)).toThrow(RangeError)
  expect(() => search.slice(2n, 1n)).toThrow(RangeError)
  expect(() => search.slice(0n, 3n)).toThrow(RangeError)
  expect(() => search.slice(3n, 3n)).toThrow(RangeError)
  // @ts-expect-error indices must be bigints
  expect(() => search.at(0)).toThrow(TypeError)
  // @ts-expect-error start must be a bigint
  expect(() => search.slice(0, 1n)).toThrow(TypeError)
  // @ts-expect-error end must be a bigint
  expect(() => search.slice(0n, 1)).toThrow(TypeError)
})
