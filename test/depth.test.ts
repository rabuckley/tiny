import * as fc from 'fast-check'
import { expect, test } from 'vitest'
import { array, Fail, object, string, tuple, union, unknown, type Parser } from '../src/index.ts'

const nest = (depth: number, leaf: unknown) => {
  let value = leaf
  for (let i = 0; i < depth; i++) value = [value]
  return value
}

const Json: Parser<unknown> = union(
  array((input) => Json(input)),
  string,
)
const Deep: Parser<unknown> = array((input) => Deep(input))

test('a union at the depth limit leaves sibling fields independent of key order', () => {
  const Payload = object({ data: Json, meta: object({}) })
  const data = nest(499, 'ok')
  const meta = {}
  expect(Payload({ meta, data })).toEqual({ meta, data })
  expect(Payload({ data, meta })).toEqual({ data, meta })
})

test('a nested union can fall back to another container after overflowing', () => {
  const input = [nest(499, [])]
  expect(tuple(union(Deep, array(unknown)))(input)).toEqual(input)
})

test('a cyclic branch can fall back without poisoning later siblings', () => {
  const cyclic: unknown[] = []
  cyclic.push([cyclic])
  expect(Deep(cyclic)).toEqual(new Fail([{ message: 'nested too deeply', path: [0, 0] }]))
  const result = tuple(union(Deep, array(unknown)), object({}))([cyclic, {}])
  expect(result).not.toBeInstanceOf(Fail)
})

test('a depth failure leaves the real issues of later siblings intact', () => {
  const result = tuple(Deep, object({ name: string }))([nest(499, []), { name: 0 }])
  expect(result).toEqual(
    new Fail([
      { path: Array(500).fill(0), message: 'nested too deeply' },
      { path: [1, 'name'], message: 'expected string' },
    ]),
  )
})

test('every sibling can use the full remaining depth, even when inputs are shared', () => {
  return fc.assert(
    fc.property(fc.integer({ min: 1, max: 499 }), fc.boolean(), (depth, reverse) => {
      const shared = nest(500 - depth, 'ok')
      const siblings = [shared, shared, ['shallow']]
      const input = nest(depth - 1, reverse ? siblings.toReversed() : siblings)
      expect(Json(input)).toEqual(input)
    }),
    { seed: 1 },
  )
})
