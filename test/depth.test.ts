import * as fc from 'fast-check'
import { expect, test } from 'vitest'
import {
  array,
  fail,
  number,
  object,
  ok,
  string,
  tuple,
  union,
  unknown,
  type Parser,
} from '../src/index.ts'

const nest = (depth: number, leaf: unknown) => {
  let value = leaf
  for (let i = 0; i < depth; i++) value = [value]
  return value
}

const Json: Parser = union(
  array((input) => Json(input)),
  string,
)
const Deep: Parser = array((input) => Deep(input))

test('a recursive union keeps the depth failure when earlier alternatives fill the issue budget', () => {
  const nested: Parser = union(
    number,
    array((input) => nested(input)),
  )
  const { issues } = nested(nest(600, 0))
  expect(issues?.[0]).toEqual({ message: 'expected number', path: [] })
  expect(issues).toContainEqual({ message: 'nested too deeply', path: Array(500).fill(0) })
})

test('a full container makes room for the first depth failure only', () => {
  const cyclic: unknown[] = Array(100).fill(0)
  cyclic.push(cyclic, cyclic)
  const { issues } = Deep(cyclic)
  expect(issues).toHaveLength(100)
  expect(issues?.slice(-2)).toEqual([
    { message: 'expected array', path: [98] },
    { message: 'nested too deeply', path: [100] },
  ])
})

test('a union at the depth limit leaves sibling fields independent of key order', () => {
  const Payload = object({ data: Json, meta: object({}) })
  const data = nest(499, 'ok')
  const meta = {}
  expect(Payload({ meta, data })).toEqual(ok({ meta, data }))
  expect(Payload({ data, meta })).toEqual(ok({ data, meta }))
})

test('a nested union can fall back to another container after overflowing', () => {
  const input = [nest(499, [])]
  expect(tuple(union(Deep, array(unknown)))(input)).toEqual(ok(input))
})

test('a cyclic branch can fall back without poisoning later siblings', () => {
  const cyclic: unknown[] = []
  cyclic.push([cyclic])
  expect(Deep(cyclic)).toEqual(fail('nested too deeply', [0, 0]))
  const result = tuple(union(Deep, array(unknown)), object({}))([cyclic, {}])
  expect(result.issues).toBeUndefined()
})

test('a depth failure leaves the real issues of later siblings intact', () => {
  const result = tuple(Deep, object({ name: string }))([nest(499, []), { name: 0 }])
  expect(result).toEqual({
    issues: [
      { path: Array(500).fill(0), message: 'nested too deeply' },
      { path: [1, 'name'], message: 'expected string' },
    ],
  })
})

test('every sibling can use the full remaining depth, even when inputs are shared', () => {
  return fc.assert(
    fc.property(fc.integer({ min: 1, max: 499 }), fc.boolean(), (depth, reverse) => {
      const shared = nest(500 - depth, 'ok')
      const siblings = [shared, shared, ['shallow']]
      const input = nest(depth - 1, reverse ? siblings.toReversed() : siblings)
      expect(Json(input)).toEqual(ok(input))
    }),
    { seed: 1 },
  )
})
