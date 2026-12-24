import * as fc from 'fast-check'
import { runInNewContext } from 'node:vm'
import { Fail } from '../src/index.ts'
import { show, type Branch, type Kind, type Primitive, type Schema } from './model.ts'

const symbol = Symbol('s')

const ordinaryKeys = ['a', 'b', 'c', '0', '1', '-1', '', 'length']
const hostileKeys = [
  '__proto__',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '__defineGetter__',
  'prototype',
  'then',
  '01',
  '1.5',
  '4294967295',
  'NaN',
  'undefined',
]
const ordinaryKey = fc.constantFrom(...ordinaryKeys)
const anyKey = fc.oneof(
  { weight: 6, arbitrary: ordinaryKey },
  { weight: 4, arbitrary: fc.constantFrom(...hostileKeys) },
  { weight: 1, arbitrary: fc.string({ maxLength: 3 }) },
)

const ordinaryPrimitive: fc.Arbitrary<Primitive> = fc.oneof(
  fc.constantFrom<Primitive[]>(
    '',
    'a',
    'abc',
    0,
    -0,
    1,
    0.1,
    2 ** 53,
    true,
    false,
    null,
    undefined,
    NaN,
    Infinity,
    -Infinity,
  ),
  fc.string({ maxLength: 4 }),
  fc.double(),
)
const anyPrimitive: fc.Arbitrary<Primitive> = fc.oneof(
  { weight: 6, arbitrary: ordinaryPrimitive },
  {
    weight: 1,
    arbitrary: fc.constantFrom<Primitive[]>(0n, 1n, symbol, Symbol.iterator, '__proto__'),
  },
)

// None looks like an index, because objects list those first, and so would the message.
const tags = ['a', 'b', 'c', 'abc', '', '-1', '__proto__', 'toString']
// Strings and arrays can own the last two.
const tagKeys = ['a', 'b', '__proto__', '0', '1']

export type SchemaOptions = {
  depth?: number
  without?: readonly Kind[]
  /** Only schemas that zod and valibot can also express, over keys they do not special-case. */
  shared?: boolean
  strict?: boolean
  /** No empty `literal`, `union` or `tagged`. A `refine` can still reject everything. */
  inhabited?: boolean
  /** `'guarded'` allows `self` only inside a further container. Elsewhere, parsing would never end. */
  self?: 'guarded' | 'allowed' | undefined
}

export function schemas(options: SchemaOptions = {}): fc.Arbitrary<Schema> {
  const { depth = 3, without = [], shared = false, strict = false, inhabited = false } = options
  const minLength = inhabited ? 1 : 0
  const deeper = (self: SchemaOptions['self']) => schemas({ ...options, depth: depth - 1, self })
  const inner = depth > 0 ? deeper(options.self) : undefined
  const key = shared ? ordinaryKey : anyKey

  const leaves: [number, Kind, fc.Arbitrary<Schema>][] = [
    [1, 'unknown', fc.constant({ kind: 'unknown' })],
    [2, 'string', fc.constant({ kind: 'string' })],
    [2, 'number', fc.constant({ kind: 'number' })],
    [2, 'boolean', fc.constant({ kind: 'boolean' })],
    [
      2,
      'literal',
      fc
        .array(shared ? ordinaryPrimitive : anyPrimitive, { minLength, maxLength: 3 })
        .map((values) => ({ kind: 'literal', values })),
    ],
  ]
  if (options.self === 'allowed') leaves.push([8, 'self', fc.constant({ kind: 'self' })])

  const nodes = inner ? compoundsOf(inner) : []
  return fc.oneof(
    ...[...leaves, ...nodes]
      .filter(([, kind]) => !without.includes(kind))
      .map(([weight, , arbitrary]) => ({ weight, arbitrary })),
  )

  function compoundsOf(same: fc.Arbitrary<Schema>): [number, Kind, fc.Arbitrary<Schema>][] {
    const part = options.self ? deeper('allowed') : same
    // A transform can make a value deeper, and recursion on that might never end.
    const closed = options.self ? deeper(undefined) : same
    const fields = fc.uniqueArray(fc.record({ key, optional: fc.boolean(), schema: part }), {
      selector: (field) => field.key,
      maxLength: 4,
    })
    const strip = strict ? fc.constant(false) : fc.boolean()
    return [
      [3, 'array', part.map((item) => ({ kind: 'array', item }))],
      [3, 'tuple', fc.array(part, { maxLength: 3 }).map((items) => ({ kind: 'tuple', items }))],
      [
        8,
        'object',
        fc.record({
          kind: fc.constant('object' as const),
          fields,
          strip,
        }),
      ],
      [3, 'record', part.map((value) => ({ kind: 'record', value }))],
      [
        3,
        'union',
        fc.array(same, { minLength, maxLength: 3 }).map((members) => ({ kind: 'union', members })),
      ],
      [
        2,
        'tagged',
        fc.constantFrom(...tagKeys).chain((tagKey) => {
          const declaring = fc
            .tuple(fc.constantFrom(...tags), fields, strip)
            .map(([tag, others, stripped]): Branch => ({
              tag,
              schema: {
                kind: 'object',
                fields: [
                  { key: tagKey, optional: false, schema: { kind: 'literal', values: [tag] } },
                  ...others.filter((f) => f.key !== tagKey),
                ],
                strip: stripped,
              },
            }))
          const any = fc.record({ tag: fc.constantFrom(...tags), schema: same })
          return fc
            .uniqueArray(
              inhabited
                ? declaring
                : fc.oneof({ weight: 2, arbitrary: declaring }, { weight: 1, arbitrary: any }),
              { selector: (branch) => branch.tag, minLength, maxLength: 5 },
            )
            .map((branches): Schema => ({ kind: 'tagged', key: tagKey, branches }))
        }),
      ],
      // The body needs a level for a container, and one inside it for `self`.
      ...(depth > 1
        ? [
            [
              3,
              'recursive',
              deeper('guarded')
                .filter((body) => show(body).includes('self()'))
                .map((body) => ({ kind: 'recursive', body })),
            ] satisfies [number, Kind, fc.Arbitrary<Schema>],
          ]
        : []),
      [
        2,
        'refine',
        fc.record({
          kind: fc.constant('refine' as const),
          of: same,
          rule: fc.oneof(
            { weight: 4, arbitrary: fc.constantFrom('truthy' as const, 'short' as const) },
            { weight: 1, arbitrary: fc.constant('never' as const) },
          ),
        }),
      ],
      [
        2,
        'transform',
        fc.record({
          kind: fc.constant('transform' as const),
          of: same,
          into: fc.constantFrom('wrapped' as const, 'typeof' as const, 'undefined' as const),
        }),
      ],
      // Two unrelated schemas rarely accept the same value, so often repeat the first.
      [
        2,
        'pipe',
        fc.oneof(
          fc.record({ kind: fc.constant('pipe' as const), of: same, next: closed }),
          closed.map((of) => ({ kind: 'pipe' as const, of, next: of })),
        ),
      ],
    ]
  }
}

export const pipeKinds = ['refine', 'transform', 'pipe'] as const

class Instance {
  a = 1
}
class ArraySubclass extends Array<unknown> {}
const foreignPrototype: object = runInNewContext('Object.prototype')
const foreignInstance: object = runInNewContext('new (class { a = 1 })')

const disguises = {
  plain: (o: object) => o,
  frozen: (o: object) => Object.freeze(o),
  nullPrototype: (o: object) => Object.setPrototypeOf(o, null),
  foreign: (o: object) => Object.setPrototypeOf(o, foreignPrototype),
  symbolKey: (o: object) => Object.assign(o, { [symbol]: 'ignored' }),
  hiddenKey: (o: object) =>
    Object.hasOwn(o, 'c')
      ? o
      : Object.defineProperty(o, 'c', { value: 'ignored', configurable: true }),
  accessors: (o: object) => {
    for (const [key, value] of Object.entries(o))
      Object.defineProperty(o, key, { get: () => value, enumerable: true, configurable: true })
    return o
  },
  proxy: (o: object) => new Proxy(o, {}),
}
const spoilers = {
  instance: (o: object) => Object.setPrototypeOf(o, Instance.prototype),
  inheriting: (o: object) => Object.setPrototypeOf(o, { a: 'inherited' }),
  hideAll: (o: object) => {
    for (const key of Object.keys(o)) Object.defineProperty(o, key, { enumerable: false })
    return o
  },
}
const disguise = fc.oneof(
  { weight: 3, arbitrary: fc.constant(disguises.plain) },
  { weight: 2, arbitrary: fc.constantFrom(...Object.values(disguises)) },
)
const spoiler = fc.constantFrom(...Object.values(spoilers))

const strange = fc.constantFrom<unknown[]>(
  new Date(0),
  new Map([['a', 1]]),
  new Set(),
  /a/u,
  new Instance(),
  new String('abc'),
  new Number(1),
  new Uint8Array(2),
  new Error('e'),
  Promise.resolve(),
  foreignInstance,
  ArraySubclass.of<unknown>('a', 1),
  () => 1,
  Instance,
  Math,
  JSON,
  Object.prototype,
  Array.prototype,
  [, 'a'],
  new Array(3),
  (function (..._: unknown[]) {
    return arguments
  })('a', 1),
  Object.freeze(
    new Fail([{ message: 'a Fail as input', path: ['x', 1, symbol], code: 'c', values: [1] }]),
  ),
)

export const hostile: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: anyPrimitive },
  { weight: 3, arbitrary: strange },
  { weight: 1, arbitrary: fc.array(anyPrimitive, { maxLength: 3 }) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        fc.array(fc.tuple(anyKey, anyPrimitive), { maxLength: 3 }),
        fc.oneof(disguise, spoiler),
      )
      .map(([entries, wrap]) => wrap(Object.fromEntries(entries))),
  },
)

const tame: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: ordinaryPrimitive },
  { weight: 1, arbitrary: fc.array(ordinaryPrimitive, { maxLength: 3 }) },
  { weight: 1, arbitrary: fc.dictionary(ordinaryKey, ordinaryPrimitive, { maxKeys: 3 }) },
)

export type InputOptions = {
  /** Chance in 100 that a given node departs from the schema. */
  noise: number
  /** Use only the values and objects that zod and valibot agree on. */
  shared?: boolean
  /** The nearest `recursive` around the schema, and how many more times to follow `self` to it. */
  self?: { schema: Schema; times: number }
}

/** Puts the tag where `tagged` finds it in an array or a string. Objects declare theirs. */
const withTag = (value: unknown, key: string, tag: string): unknown => {
  if (!/^\d$/u.test(key)) return value
  if (typeof value === 'string') return value.padEnd(Number(key), 'x').slice(0, Number(key)) + tag
  return Array.isArray(value) && value.length > Number(key) ? value.with(Number(key), tag) : value
}

/** Follows `refine` and `pipe` only approximately. */
export function inputs(schema: Schema, options: InputOptions): fc.Arbitrary<unknown> {
  const { noise, shared = false } = options
  const stray = shared ? tame : hostile
  const rarely = <T>(odd: fc.Arbitrary<T>, usual: fc.Arbitrary<T>): fc.Arbitrary<T> =>
    noise === 0
      ? usual
      : fc.oneof({ weight: 100 - noise, arbitrary: usual }, { weight: noise, arbitrary: odd })
  const inner = (s: Schema) => inputs(s, options)
  const dress = shared
    ? fc.constantFrom(disguises.plain, disguises.frozen, disguises.nullPrototype)
    : rarely(spoiler, disguise)
  const assemble = (entries: fc.Arbitrary<[string, unknown][]>) =>
    fc.tuple(entries, dress).map(([list, wrap]) => wrap(Object.fromEntries(list)) as unknown)

  const matching = (): fc.Arbitrary<unknown> => {
    switch (schema.kind) {
      case 'unknown':
        return noise === 0 ? anyPrimitive : stray
      case 'string':
        return fc.string({ maxLength: 4 })
      case 'number':
        return fc.oneof(
          fc.constantFrom(0, -0, 1),
          fc.double({ noNaN: true, noDefaultInfinity: true }),
        )
      case 'boolean':
        return fc.boolean()
      case 'literal':
        return schema.values.length > 0 ? fc.constantFrom(...schema.values) : stray
      case 'array': {
        const list = fc.array(inner(schema.item), { maxLength: 4 })
        return rarely(
          list.map((l) => Object.assign(new Array(l.length + 1), { ...l })),
          list,
        )
      }
      case 'tuple': {
        const list = fc.tuple<unknown[]>(...schema.items.map(inner))
        return rarely(
          fc.oneof(
            list.map((l) => l.slice(1)),
            list.map((l) => [...l, undefined]),
          ),
          list,
        )
      }
      case 'record':
        return assemble(
          fc.array(fc.tuple(shared ? ordinaryKey : anyKey, inner(schema.value)), { maxLength: 3 }),
        )
      case 'object': {
        const known = schema.fields.map((f) => {
          const entry = inner(f.schema).map((value): [string, unknown][] => [[f.key, value]])
          const absent = fc.constant<[string, unknown][]>([])
          return f.optional ? fc.oneof(entry, absent) : rarely(absent, entry)
        })
        const surplus = fc
          .tuple(shared ? ordinaryKey : anyKey, stray)
          .map((e): [string, unknown][] => [e])
        const all = fc.tuple(
          ...known,
          schema.strip && noise ? surplus : rarely(surplus, fc.constant<[string, unknown][]>([])),
        )
        return assemble(
          fc.tuple(all, fc.boolean()).map(([parts, flip]) => {
            const entries = [...parts.at(-1)!, ...parts.slice(0, -1).flat()]
            return flip ? [...entries.slice(1), ...entries.slice(0, 1)] : entries
          }),
        )
      }
      case 'union':
        return schema.members.length > 0 ? fc.oneof(...schema.members.map(inner)) : stray
      case 'tagged':
        return schema.branches.length > 0
          ? fc.oneof(
              ...schema.branches.map((b) =>
                inner(b.schema).map((value) => withTag(value, schema.key, b.tag)),
              ),
            )
          : stray
      case 'recursive':
        return inputs(schema.body, { ...options, self: { schema, times: 2 } })
      case 'self': {
        const { schema: target, times } = options.self!
        if (target.kind !== 'recursive') throw new Error('self must stand for a recursive schema')
        if (times === 0) return fc.oneof(fc.constantFrom<unknown[]>([], {}), stray)
        return inputs(target.body, { ...options, self: { schema: target, times: times - 1 } })
      }
      case 'refine':
      case 'transform':
        return inner(schema.of)
      case 'pipe':
        return fc.oneof(inner(schema.of), inner(schema.next))
    }
  }
  return rarely(stray, matching())
}

export type Case = { schema: Schema; input: unknown }

export const cases = (options?: SchemaOptions, noise = 4): fc.Arbitrary<Case> =>
  schemas(options).chain((schema) =>
    inputs(schema, { noise, shared: options?.shared ?? false }).map((input) => ({ schema, input })),
  )
