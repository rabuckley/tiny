import * as v from 'valibot'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import {
  Fail,
  number,
  object,
  pipe,
  record,
  string,
  tuple,
  union,
  unknown,
  type Parser,
} from '../src/index.ts'
import type { Kind } from './model.ts'
import { messagesUnseen, properties, tally } from './properties.ts'

// `self` is never outermost, but every `recursive` has one.
const kinds: Record<Exclude<Kind, 'self'>, true> = {
  unknown: true,
  string: true,
  number: true,
  boolean: true,
  literal: true,
  array: true,
  tuple: true,
  object: true,
  record: true,
  union: true,
  tagged: true,
  recursive: true,
  refine: true,
  transform: true,
  pipe: true,
}

describe('for every schema and input', () => {
  for (const property of properties)
    test(property.name, () => property.assert({ numRuns: 5000, seed: 1 }))

  test('both outcomes were common, so the properties above were really exercised', () => {
    for (const [name, { accepted, rejected }] of tally) {
      if (name === 'unknown') continue
      expect(accepted, `${name} accepted`).toBeGreaterThan(50)
      expect(rejected, `${name} rejected`).toBeGreaterThan(name in kinds ? 5 : 500)
    }
    expect([...tally.keys()]).toEqual(expect.arrayContaining(Object.keys(kinds)))
    expect([...messagesUnseen]).toEqual([])
  })
})

describe('intended differences from zod', () => {
  class Point {
    x = 1
  }
  const differences: [string, Parser<unknown>, z.ZodType, unknown, 'accept' | 'reject'][] = [
    [
      'class instances are not plain objects',
      object({ x: number }),
      z.strictObject({ x: z.number() }),
      new Point(),
      'reject',
    ],
    ['a Map is not an empty object', object({}), z.strictObject({}), new Map(), 'reject'],
    [
      'inherited properties do not satisfy a key',
      object({ toString: unknown }),
      z.strictObject({ toString: z.unknown() }),
      {},
      'reject',
    ],
    [
      'hidden properties do not satisfy a key',
      object({ x: number }),
      z.strictObject({ x: z.number() }),
      Object.defineProperty({}, 'x', { value: 1 }),
      'reject',
    ],
    [
      'a __proto__ entry in a record is checked',
      record(number),
      z.record(z.string(), z.number()),
      JSON.parse('{"__proto__":"no"}'),
      'reject',
    ],
    [
      'a declared __proto__ key is checked',
      object({ ['__proto__']: number }),
      z.strictObject({ ['__proto__']: z.number() }),
      JSON.parse('{"__proto__":"no"}'),
      'reject',
    ],
    [
      'an unexpected key is still an error after a pipe into a union',
      pipe(object({}), union(object({}, 'strip'))),
      z.strictObject({}).pipe(z.union([z.object({}), z.object({})])),
      { x: 1 },
      'reject',
    ],
    [
      'symbol keys in a record are ignored',
      record(number),
      z.record(z.string(), z.number()),
      { [Symbol()]: 'no' },
      'accept',
    ],
  ]
  test.each(differences)('%s', (_, ours, theirs, input, outcome) => {
    expect(ours(input) instanceof Fail).toBe(outcome === 'reject')
    expect(theirs.safeParse(input).success).toBe(outcome === 'reject')
  })
})

describe('intended differences from valibot', () => {
  const differences: [string, Parser<unknown>, v.GenericSchema, unknown][] = [
    ['infinities are not numbers', number, v.number(), Infinity],
    ['a tuple must have its full length', tuple(unknown), v.strictTuple([v.unknown()]), []],
    ['an array is not an object', object({}), v.strictObject({}), []],
    ['an array is not a record', record(string), v.record(v.string(), v.string()), ['a']],
    ['a Map is not an empty object', object({}), v.strictObject({}), new Map()],
  ]
  test.each(differences)('%s', (_, ours, theirs, input) => {
    expect(ours(input)).toBeInstanceOf(Fail)
    expect(v.safeParse(theirs, input).success).toBe(true)
  })
})
