import { runInNewContext } from 'node:vm'
import { describe, expect, test } from 'vitest'
import {
  array,
  boolean,
  check,
  Fail,
  fail,
  type Issue,
  literal,
  number,
  object,
  optional,
  parse,
  type Parser,
  pipe,
  record,
  string,
  tagged,
  tuple,
  union,
  unknown,
} from '../src/index.ts'
import { standard } from '../src/standard.ts'

const issuesOf = (result: unknown): readonly Issue[] => {
  if (!(result instanceof Fail)) throw new TypeError('expected the input to be rejected')
  return result.issues
}

const issue = (message: string, ...path: PropertyKey[]): Issue => ({ message, path })

/** `JSON.parse` makes `__proto__` an own key, where an object literal would set the prototype. */
const json = (text: string): unknown => JSON.parse(text)

const withPollutedPrototype = <T>(key: string, value: unknown, run: () => T): T => {
  Object.defineProperty(Object.prototype, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
  try {
    return run()
  } finally {
    delete (Object.prototype as Record<string, unknown>)[key]
  }
}

describe('primitives', () => {
  const symbol = Symbol('s')
  const samples = [
    '',
    'a',
    0,
    -0,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    1n,
    true,
    false,
    null,
    undefined,
    symbol,
    {},
    [],
    () => 1,
    new String('a'),
    new Number(1),
    new Boolean(true),
  ]

  test.each([
    ['string', string, ['', 'a']],
    ['number', number, [0, -0, 1.5]],
    ['boolean', boolean, [true, false]],
  ] as const)('%s accepts only its own primitives, unchanged', (name, parser, accepted) => {
    const results = samples.map((sample) => parser(sample))
    expect(results.filter((result) => !(result instanceof Fail))).toStrictEqual(accepted)
    for (const result of results)
      if (result instanceof Fail) expect(result.issues).toStrictEqual([issue(`expected ${name}`)])
  })

  test('unknown returns every input as is', () => {
    for (const sample of samples) expect(unknown(sample)).toBe(sample)
  })
})

describe('literal', () => {
  test('accepts each of its values and nothing that merely coerces to one', () => {
    const symbol = Symbol('s')
    const values = ['1', 2, 3n, true, null, undefined, symbol] as const
    const parser = literal(...values)
    for (const value of values) expect(parser(value)).toBe(value)
    for (const other of [1, '2', 3, 'true', false, 'null', '', 0, Symbol('s'), {}])
      expect(issuesOf(parser(other))).toStrictEqual([
        {
          ...issue('expected 1 | 2 | 3 | true | null | undefined | Symbol(s)'),
          code: 'expected one of',
          values: ['1', '2', '3', 'true', 'null', 'undefined', 'Symbol(s)'],
        },
      ])
  })

  test('matches NaN, and does not distinguish the zeros', () => {
    expect(literal(NaN)(NaN)).toBeNaN()
    expect(literal(0)(-0)).toBe(-0)
  })

  test('with no values rejects everything', () => {
    expect(literal()(undefined)).toBeInstanceOf(Fail)
  })
})

describe('pipe', () => {
  test('hands the parsed value on and returns what the next step returns', () => {
    const length = pipe(string, (s) => s.length)
    expect(length('abc')).toBe(3)
    expect(pipe(length, literal(3))('abc')).toBe(3)
    expect(issuesOf(pipe(length, literal(3))('ab'))).toStrictEqual([
      { ...issue('expected 3'), code: 'expected one of', values: ['3'] },
    ])
  })

  test('does not run the next step on a rejected value', () => {
    const parser = pipe(string, () => {
      throw new Error('unreachable')
    })
    expect(issuesOf(parser(1))).toStrictEqual([issue('expected string')])
  })

  test('a cross-field check can blame a nested key', () => {
    const range = pipe(object({ min: number, max: number }), (r) =>
      r.min <= r.max ? r : fail('must be at least min', ['max']),
    )
    expect(range({ min: 1, max: 2 })).toStrictEqual({ min: 1, max: 2 })
    expect(issuesOf(array(range)([{ min: 2, max: 1 }]))).toStrictEqual([
      issue('must be at least min', 0, 'max'),
    ])
  })
})

describe('union', () => {
  test('the first parser to succeed wins, and later ones do not run', () => {
    const parser = union(
      number,
      pipe(string, (s) => `first ${s}`),
      pipe(string, () => {
        throw new Error('unreachable')
      }),
    )
    expect(parser(1)).toBe(1)
    expect(parser('a')).toBe('first a')
  })

  test('reports the issues of every member in order, with their paths', () => {
    expect(issuesOf(union(string, object({ a: number, b: number }))({ a: 'x' }))).toStrictEqual([
      issue('expected string'),
      issue('expected number', 'a'),
      issue('missing key', 'b'),
    ])
  })

  test('with no members rejects everything', () => {
    expect(issuesOf(union()(1))).toStrictEqual([])
  })
})

describe('array', () => {
  test('parses every item', () => {
    expect(array(pipe(string, Number))(['1', '2'])).toStrictEqual([1, 2])
    expect(array(string)([])).toStrictEqual([])
  })

  test('reports every bad item at its index', () => {
    expect(issuesOf(array(array(number))([[1, 'a'], 2, [null]]))).toStrictEqual([
      issue('expected number', 0, 1),
      issue('expected array', 1),
      issue('expected number', 2, 0),
    ])
  })

  test('rejects array-likes', () => {
    for (const input of [{ length: 0 }, 'ab', new Set(), new Uint8Array(1), null, undefined])
      expect(issuesOf(array(unknown)(input))).toStrictEqual([issue('expected array')])
  })

  test('accepts arrays from another realm', () => {
    expect(array(number)(runInNewContext('[1, 2]'))).toStrictEqual([1, 2])
  })

  test('reads a hole as undefined', () => {
    const sparse = [1, , 3]
    expect(issuesOf(array(number)(sparse))).toStrictEqual([issue('expected number', 1)])
    expect(array(unknown)(sparse)).toStrictEqual([1, undefined, 3])
  })
})

describe('data for translation', () => {
  const data = { code: 'min length', values: [8] }
  const located = { message: 'expected 8+ characters', ...data }

  test('check and fail attach it to the issue', () => {
    const long = check(string, (s) => s.length >= 8, 'expected 8+ characters', ['here'], data)
    expect(issuesOf(long('short'))).toStrictEqual([{ ...located, path: ['here'] }])
    expect(issuesOf(fail('expected 8+ characters', [], data))).toStrictEqual([
      { ...located, path: [] },
    ])
  })

  test('only the translation fields of metadata can affect an issue', () => {
    const metadata = {
      ...data,
      message: 'unrelated',
      path: 'invalid',
      get extra(): never {
        throw new Error('unrelated getter')
      },
    }
    const expected = [{ ...located, path: ['password'] }]
    expect(fail(located.message, ['password'], metadata).issues).toStrictEqual(expected)
    const password = check(string, () => false, located.message, ['password'], metadata)
    expect(issuesOf(password(''))).toStrictEqual(expected)
    expect(() => parse(password, '')).toThrow('password: expected 8+ characters')
  })

  test('metadata can supply code and values through inherited getters', () => {
    class Metadata {
      get code() {
        return data.code
      }
      get values() {
        return data.values
      }
    }
    expect(fail(located.message, [], new Metadata()).issues).toStrictEqual([
      { ...located, path: [] },
    ])
  })

  test('it survives nesting in every container', () => {
    const bad = () => fail('expected 8+ characters', [], data)
    const nested = object({ a: array(tuple(record(union(bad, bad)))) })
    const expected = { ...located, path: ['a', 0, 0, 'k'] }
    expect(issuesOf(nested({ a: [[{ k: 1 }]] }))).toStrictEqual([expected, expected])
    expect(standard(nested)['~standard'].validate({ a: [[{ k: 1 }]] })).toStrictEqual({
      issues: [expected, expected],
    })
  })

  test('an empty code survives nesting', () => {
    const empty = { code: '', values: [] }
    expect(issuesOf(array(() => fail('no', [], empty))([1]))).toStrictEqual([
      { message: 'no', path: [0], ...empty },
    ])
  })

  test('the issues of a literal can be serialised, whatever its values', () => {
    const issues = issuesOf(literal(1n, Symbol('s'))(0))
    expect(structuredClone(issues)).toStrictEqual(issues)
    expect(JSON.parse(JSON.stringify(issues))).toStrictEqual(issues)
  })

  test('changing one failure does not change the next', () => {
    const parser = literal('a')
    ;(issuesOf(parser(0))[0]!.values as unknown[]).push('added')
    expect(issuesOf(parser(0))[0]!.values).toStrictEqual(['a'])
  })
})

describe('tuple', () => {
  const pair = tuple(string, number)

  test('parses each position with its own parser', () => {
    expect(pair(['a', 1])).toStrictEqual(['a', 1])
    expect(tuple()([])).toStrictEqual([])
    expect(issuesOf(pair([1, 'a']))).toStrictEqual([
      issue('expected string', 0),
      issue('expected number', 1),
    ])
  })

  test('rejects any other length, and non-arrays', () => {
    for (const input of [[], ['a'], ['a', 1, 2], { 0: 'a', 1: 1, length: 2 }, 'ab', null])
      expect(issuesOf(pair(input))).toStrictEqual([
        { ...issue('expected array of length 2'), code: 'expected length', values: [2] },
      ])
  })

  test('reads a hole as undefined', () => {
    expect(issuesOf(pair(['a', ,]))).toStrictEqual([issue('expected number', 1)])
  })
})

describe('object keys', () => {
  test('parses every key and returns only the parsed values', () => {
    expect(object({ a: pipe(string, Number), b: boolean })({ b: true, a: '1' })).toStrictEqual({
      a: 1,
      b: true,
    })
    expect(object({})({})).toStrictEqual({})
  })

  test('reports bad, unexpected and missing keys together, each at its path', () => {
    const parser = object({ a: number, b: object({ c: number }), d: number })
    const issues = issuesOf(parser({ a: 'x', b: { c: 'y', e: 1 }, f: 1 }))
    expect(issues).toHaveLength(5)
    expect(issues).toEqual(
      expect.arrayContaining([
        issue('expected number', 'a'),
        issue('expected number', 'b', 'c'),
        issue('unexpected key', 'b', 'e'),
        issue('unexpected key', 'f'),
        issue('missing key', 'd'),
      ]),
    )
  })

  test("'strip' leaves unknown keys out but still requires and checks the known ones", () => {
    const parser = object({ a: number, b: optional(number) }, 'strip')
    expect(parser({ a: 1, x: 1, toString: 1 })).toStrictEqual({ a: 1 })
    expect(issuesOf(parser({ b: 'x', x: 1 }))).toStrictEqual([
      issue('expected number', 'b'),
      issue('missing key', 'a'),
    ])
  })

  test("'strip' does not reach into nested objects", () => {
    expect(issuesOf(object({ a: object({}) }, 'strip')({ a: { x: 1 }, y: 1 }))).toStrictEqual([
      issue('unexpected key', 'a', 'x'),
    ])
  })

  test('a present undefined is a value, not an absent key', () => {
    const maybe = union(number, literal(undefined))
    expect(object({ a: maybe })({ a: undefined })).toStrictEqual({ a: undefined })
    expect(issuesOf(object({ a: maybe })({}))).toStrictEqual([issue('missing key', 'a')])

    expect(object({ a: optional(maybe) })({ a: undefined })).toStrictEqual({ a: undefined })
    expect(object({ a: optional(maybe) })({})).toStrictEqual({})
    expect(issuesOf(object({ a: optional(number) })({ a: undefined }))).toStrictEqual([
      issue('expected number', 'a'),
    ])
  })

  test('the parser of an absent optional key does not run', () => {
    const withDefault = pipe(unknown, () => 'default')
    expect(object({ a: optional(withDefault) })({})).toStrictEqual({})
  })

  test('ignores symbol and non-enumerable keys in the input', () => {
    const input = Object.defineProperty({ a: 1, [Symbol('s')]: 1 }, 'hidden', { value: 1 })
    expect(object({ a: number })(input)).toStrictEqual({ a: 1 })
    expect(record(number)(input)).toStrictEqual({ __proto__: null, a: 1 })
  })

  test('rejects symbol keys in the shape when called from JavaScript', () => {
    const shape: Record<string, Parser<unknown>> = { name: string, [Symbol('id')]: number }
    expect(() => object(shape)).toThrow(new TypeError('expected string key'))
  })

  test('declared string keys are checked even if hidden on the shape', () => {
    const shape = Object.defineProperty({ id: number }, 'id', { enumerable: false })
    const parser = object(shape)
    expect(issuesOf(parser({}))).toStrictEqual([issue('missing key', 'id')])
    expect(issuesOf(parser({ id: 'x' }))).toStrictEqual([issue('expected number', 'id')])
    expect(parse(parser, { id: 1 }).id).toBe(1)
  })

  test('changing the shape afterwards does not change the parser', () => {
    const shape: Record<string, Parser<unknown>> = { a: number }
    const parser = object(shape)
    shape.b = number
    expect(parser({ a: 1 })).toStrictEqual({ a: 1 })
  })
})

describe('record', () => {
  test('accepts any keys and parses every value', () => {
    expect(record(pipe(string, Number))({ a: '1', b: '2' })).toStrictEqual({
      __proto__: null,
      a: 1,
      b: 2,
    })
    expect(record(string)({})).toStrictEqual({ __proto__: null })
  })

  test('reports every bad value at its key', () => {
    expect(issuesOf(record(record(number))({ a: { b: 'x' }, c: 1, d: {} }))).toStrictEqual([
      issue('expected number', 'a', 'b'),
      issue('expected object', 'c'),
    ])
  })
})

describe('which objects count as plain', () => {
  const parsers = [
    ['object', object({ a: optional(unknown) }, 'strip')],
    ['record', record(unknown)],
  ] as const

  class Point {
    a = 1
  }

  test.each(parsers)('%s rejects everything else', (_, parser) => {
    for (const input of [null, undefined, 1, 'a', [], [1], () => 1])
      expect(issuesOf(parser(input))).toStrictEqual([issue('expected object')])
    for (const input of [
      new Point(),
      new Map(),
      new Set(),
      new Date(),
      /a/u,
      new Error('a'),
      Promise.resolve(),
      new String('a'),
      new Uint8Array(1),
      Object.create({ a: 1 }),
      runInNewContext('new Map()'),
    ])
      expect(issuesOf(parser(input))).toStrictEqual([issue('expected plain object')])
  })

  test.each(parsers)('%s accepts null-prototype and cross-realm objects', (kind, parser) => {
    const nullPrototype = Object.assign(Object.create(null), { a: 1 })
    const expected = kind === 'record' ? nullPrototype : { a: 1 }
    expect(parser(nullPrototype)).toStrictEqual(expected)
    expect(parser(runInNewContext('({ a: 1 })'))).toStrictEqual(expected)
    expect(parser(runInNewContext('Object.assign(Object.create(null), { a: 1 })'))).toStrictEqual(
      expected,
    )
  })
})

describe('keys that also exist on Object.prototype', () => {
  const names = Object.getOwnPropertyNames(Object.prototype)

  test.each(names)('%s is an ordinary key in a shape', (name) => {
    const parser = object({ [name]: number, other: number })
    const result = parser(json(`{ "${name}": 1, "other": 2 }`)) as object
    expect(Object.entries(result)).toEqual([
      [name, 1],
      ['other', 2],
    ])
    expect(Object.getPrototypeOf(result)).toBeNull()

    expect(issuesOf(parser({ other: 2 }))).toStrictEqual([issue('missing key', name)])
    expect(issuesOf(parser(json(`{ "${name}": {}, "other": 2 }`)))).toStrictEqual([
      issue('expected number', name),
    ])
  })

  test.each(names)('%s is an ordinary optional key in a shape', (name) => {
    const parser = object({ [name]: optional(number) })
    const result = parse(parser, {})
    expect(Object.keys(result)).toEqual([])
    expect(result[name]).toBeUndefined()
    expect(parse(parser, { [name]: 42 })[name]).toBe(42)
  })

  test.each(names)('%s is an ordinary unexpected key in the input', (name) => {
    const input = json(`{ "${name}": { "admin": true } }`)
    expect(issuesOf(object({})(input))).toStrictEqual([issue('unexpected key', name)])

    const stripped = object({}, 'strip')(input)
    expect(Object.keys(stripped)).toEqual([])
    expect(Object.getPrototypeOf(stripped)).toBe(Object.prototype)
  })

  test.each(names)('%s is an ordinary key in a record', (name) => {
    expect(parse(record(number), {})[name]).toBeUndefined()
    const input = json(`{ "a": 1, "${name}": { "admin": true }, "b": 2 }`)
    const result = record(unknown)(input) as object
    expect(Object.entries(result)).toEqual([
      ['a', 1],
      [name, { admin: true }],
      ['b', 2],
    ])
    expect(Object.getPrototypeOf(result)).toBeNull()
  })
})

describe('polluted Object.prototype', () => {
  test('an inherited key does not stand in for a missing one', () => {
    const results = withPollutedPrototype('a', 1, () => [
      object({ a: number })({}),
      object({ a: number }, 'strip')({}),
    ])
    for (const result of results)
      expect(issuesOf(result)).toStrictEqual([issue('missing key', 'a')])
  })

  test('an inherited key is neither unexpected nor copied', () => {
    const parser = object({ a: number, polluted: optional(string) })
    withPollutedPrototype('polluted', 1, () => {
      expect(object({ a: number })({ a: 1 })).toStrictEqual({ a: 1 })
      const result = parse(parser, { a: 1 })
      expect(result.polluted).toBeUndefined()
      expect(result).toStrictEqual({ __proto__: null, a: 1 })
      expect(record(number)({ a: 1 })).toStrictEqual({ __proto__: null, a: 1 })
    })
  })

  test('an inherited parser does not make an unknown key acceptable', () => {
    const result = withPollutedPrototype('b', unknown, () => object({ a: number })({ a: 1, b: 2 }))
    expect(issuesOf(result)).toStrictEqual([issue('unexpected key', 'b')])
  })
})

describe('parsers written by users', () => {
  const nestings: [string, (parser: Parser<unknown>) => Parser<unknown>, unknown, PropertyKey[]][] =
    [
      ['array', array, [0], [0]],
      ['tuple', (parser) => tuple(parser), [0], [0]],
      ['object', (parser) => object({ a: parser }), { a: 0 }, ['a']],
      ['optional', (parser) => object({ a: optional(parser) }), { a: 0 }, ['a']],
      ['record', record, { a: 0 }, ['a']],
      ['union', (parser) => union(parser), 0, []],
      ['pipe', (parser) => pipe(parser, unknown), 0, []],
    ]

  test.each(nestings)('a Fail without issues is still a rejection inside %s', (_, wrap, input) => {
    expect(issuesOf(wrap(() => new Fail([]))(input))).toStrictEqual([])
  })

  test.each(nestings)('one Fail can be returned repeatedly inside %s', (_, wrap, input, path) => {
    const shared = fail('no', ['x'])
    const parser = wrap(() => shared)
    for (let i = 0; i < 2; i++)
      expect(issuesOf(parser(input))).toStrictEqual([issue('no', ...path, 'x')])
    expect(shared.issues).toStrictEqual([issue('no', 'x')])
  })

  test('one Fail can be returned for several items of the same input', () => {
    const shared = fail('no')
    expect(issuesOf(array(() => shared)([0, 0]))).toStrictEqual([issue('no', 0), issue('no', 1)])
  })

  test('recursive schemas refer to themselves by name', () => {
    type Tree = { value: number; children: Tree[] }
    const tree = (input: unknown): Tree | Fail => node(input)
    const node = object({ value: number, children: array(tree) })

    const input = { value: 1, children: [{ value: 2, children: [{ value: 3, children: [] }] }] }
    expect(tree(input)).toStrictEqual(input)
    expect(
      issuesOf(tree({ value: 1, children: [{ value: 2, children: [{ value: 'x' }] }] })),
    ).toStrictEqual([
      issue('expected number', 'children', 0, 'children', 0, 'value'),
      issue('missing key', 'children', 0, 'children', 0, 'children'),
    ])
  })
})

test('input is never mutated, and its containers never appear in the output', () => {
  // Writing to a frozen object throws in a module, so parsing proves that nothing is mutated.
  const item = Object.freeze({ a: 1 })
  const list = Object.freeze([item])
  const dictionary = Object.freeze({ item })
  const input = Object.freeze({ list, pair: list, dictionary })
  const parsed = object({ a: number })
  const result = parse(
    object({ list: array(parsed), pair: tuple(parsed), dictionary: record(parsed) }),
    input,
  )

  expect(result).toStrictEqual({
    list: [{ a: 1 }],
    pair: [{ a: 1 }],
    dictionary: { __proto__: null, item: { a: 1 } },
  })
  const inputs: unknown[] = [item, list, dictionary, input]
  for (const container of [
    result,
    result.list,
    result.list[0],
    result.pair,
    result.pair[0],
    result.dictionary,
    result.dictionary.item,
  ])
    expect(inputs).not.toContain(container)
})

describe('check', () => {
  test('keeps the values for which the predicate is true, and rejects the others', () => {
    const even = check(number, (n) => n % 2 === 0, 'expected even number')
    expect(even(2)).toBe(2)
    expect(issuesOf(even(1))).toStrictEqual([issue('expected even number')])
  })

  test('can blame a nested key', () => {
    const range = check(object({ min: number, max: number }), (r) => r.min <= r.max, 'too low', [
      'max',
    ])
    expect(issuesOf(range({ min: 2, max: 1 }))).toStrictEqual([issue('too low', 'max')])
  })

  test('does not run the predicate on a rejected value', () => {
    const parser = check(
      string,
      () => {
        throw new Error('unreachable')
      },
      'no',
    )
    expect(issuesOf(parser(1))).toStrictEqual([issue('expected string')])
  })

  test.each<[string, () => unknown]>([
    ['a promise', () => Promise.resolve(true)],
    ['nothing', () => undefined],
    ['a Fail', () => fail('no')],
    ['a value that is merely truthy', () => 'yes'],
  ])('rejects if an untyped predicate returns %s', (_, ok) => {
    expect(issuesOf(check(string, ok as () => boolean, 'rejected')('x'))).toStrictEqual([
      issue('rejected'),
    ])
  })
})

test('hundreds of thousands of failures are reported as the first 100 of each container', () => {
  const input = new Array(250_000).fill('x')
  expect(issuesOf(array(number)(input))).toHaveLength(100)
  expect(issuesOf(union(array(number), array(boolean))(input))).toHaveLength(200)
  expect(issuesOf(object({ a: array(number) })({ a: input }))).toHaveLength(100)
})

test('objects and records report at most 100 issues too, of every sort', () => {
  const keys = (prefix: string, value: unknown) =>
    Object.fromEntries(Array.from({ length: 150 }, (_, i) => [prefix + i, value]))
  expect(issuesOf(object(keys('a', number) as Record<string, Parser<number>>)({}))).toHaveLength(
    100,
  )
  expect(issuesOf(object({})(keys('a', 1)))).toHaveLength(100)
  expect(issuesOf(record(number)(keys('a', 'x')))).toHaveLength(100)
})

test('what a parser throws is passed on unchanged, whatever contains it', () => {
  const error = new Error('mine')
  const throws = (): never => {
    throw error
  }
  const nestings: [Parser<unknown>, unknown][] = [
    [pipe(throws, string), 1],
    [pipe(unknown, throws), 1],
    [union(throws, unknown), 1],
    [array(throws), [1]],
    [tuple(throws), [1]],
    [object({ a: throws }), { a: 1 }],
    [object({ a: optional(throws) }), { a: 1 }],
    [record(throws), { a: 1 }],
    [tagged('type', { a: throws }), { type: 'a' }],
    [(input) => standard(throws)['~standard'].validate(input), 1],
    [(input) => parse(throws, input), 1],
  ]
  for (const [parser, input] of nestings) {
    let caught: unknown
    try {
      parser(input)
    } catch (thrown) {
      caught = thrown
    }
    expect(caught).toBe(error)
  }
})

test('what a getter throws is passed on', () => {
  const error = new Error('mine')
  const input = {
    get a() {
      throw error
    },
  }
  expect(() => object({ a: unknown })(input)).toThrow(error)
})

describe('nesting', () => {
  const Arrays: Parser<unknown> = array((input) => Arrays(input))
  const nest = (depth: number, wrap: (inner: unknown) => unknown, innermost: unknown) => {
    let value = innermost
    for (let i = 1; i < depth; i++) value = wrap(value)
    return value
  }

  const Tuples: Parser<unknown> = (input) =>
    Array.isArray(input) && input.length > 0 ? tuple(Tuples)(input) : tuple()(input)
  const Objects: Parser<unknown> = object({ a: optional((input) => Objects(input)) })
  const Records: Parser<unknown> = record((input) => Records(input))
  test.each<[string, Parser<unknown>, (inner: unknown) => unknown, unknown]>([
    ['arrays', Arrays, (inner) => [inner], []],
    ['tuples', Tuples, (inner) => [inner], []],
    ['objects', Objects, (inner) => ({ a: inner }), {}],
    ['records', Records, (inner) => ({ a: inner }), {}],
  ])('500 %s are accepted and 501 are not', (_, parser, wrap, innermost) => {
    const accepted = nest(500, wrap, innermost)
    expect(parser(accepted)).toEqual(accepted)
    const issues = issuesOf(parser(nest(501, wrap, innermost)))
    expect(issues.map(({ message }) => message)).toContain('nested too deeply')
    // The limit must not stay in force for the next input.
    expect(parser(accepted)).toEqual(accepted)
  })

  test('it is depth that counts, not the number of containers', () => {
    const wide = Array.from({ length: 2_000 }, () => [])
    expect(Arrays(wide)).toEqual(wide)
  })

  test('input that contains itself is rejected, however often it does', () => {
    const cyclic: unknown[] = []
    cyclic.push(cyclic, cyclic)
    let calls = 0
    const Either: Parser<unknown> = union(
      array((input) => {
        if (++calls > 100_000) throw new Error('too many calls')
        return Either(input)
      }),
      array((input) => Either(input)),
    )
    expect(issuesOf(Arrays(cyclic))[0]!.message).toBe('nested too deeply')
    expect(Either(cyclic)).toBeInstanceOf(Fail)
  })

  test('a parser that throws does not use up any depth', () => {
    const Throwing: Parser<unknown> = array((input) => {
      if (input === 'throw') throw new Error('mine')
      return Throwing(input)
    })
    for (let i = 0; i < 3; i++)
      expect(() => Throwing(nest(400, (inner) => [inner], ['throw']))).toThrow('mine')
    expect(Throwing(nest(500, (inner) => [inner], []))).not.toBeInstanceOf(Fail)
  })
})

test('process.env is not a plain object, but a copy of it is', () => {
  expect(record(string)(process.env)).toBeInstanceOf(Fail)
  expect(record(string)({ ...process.env })).toEqual({ ...process.env })
})

test('a parser returning hundreds of thousands of issues does not overflow the stack', () => {
  const huge = new Fail(new Array(250_000).fill({ message: 'x', path: [] }))
  expect(issuesOf(union(() => huge, number)('x'))).toHaveLength(250_001)
  expect(issuesOf(array(() => huge)([1]))).toHaveLength(100)
})

describe('parse', () => {
  const thrownBy = (run: () => unknown): unknown => {
    try {
      run()
    } catch (error) {
      return error
    }
    throw new Error('expected a throw')
  }

  test('returns the parsed value', () => {
    expect(parse(pipe(string, Number), '1')).toBe(1)
    expect(parse(unknown, undefined)).toBe(undefined)
  })

  test('throws a TypeError listing every issue, with the Fail as its cause', () => {
    const failure = new Fail([
      issue('at the root'),
      issue('nested', 'a', 0, 'b'),
      issue('symbolic', Symbol('s'), 'c'),
    ])
    const error = thrownBy(() => parse(() => failure, 1)) as TypeError
    expect(error).toBeInstanceOf(TypeError)
    expect(error.message).toBe('at the root\na.0.b: nested\nSymbol(s).c: symbolic')
    expect(error.cause).toBe(failure)
  })

  test('throws even when the Fail has no issues', () => {
    expect(thrownBy(() => parse(() => new Fail([]), 1))).toBeInstanceOf(TypeError)
  })
})
