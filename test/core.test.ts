import { runInNewContext } from 'node:vm'
import { describe, expect, test } from 'vitest'
import {
  array,
  boolean,
  check,
  fail,
  type Issue,
  literal,
  number,
  object,
  ok,
  optional,
  parse,
  type Parser,
  pipe,
  record,
  type Result,
  string,
  tagged,
  tuple,
  union,
  unknown,
} from '../src/index.ts'
import { standard } from '../src/standard.ts'

const issuesOf = (result: Result): readonly Issue[] => {
  if (!result.issues) throw new TypeError('expected the input to be rejected')
  return result.issues
}

const issue = (message: string, ...path: PropertyKey[]): Issue => ({ message, path })

const thrownBy = (run: () => unknown): unknown => {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('expected a throw')
}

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
    expect(results.filter((result) => !result.issues).map((result) => result.value)).toStrictEqual(
      accepted,
    )
    for (const result of results)
      if (result.issues) expect(result.issues).toStrictEqual([issue(`expected ${name}`)])
  })

  test('unknown returns every input as is', () => {
    for (const sample of [...samples, ok(1)]) expect(parse(unknown, sample)).toBe(sample)
  })

  test('a failure can be passed through as data', () => {
    const data = fail('data')
    expect(unknown(data)).toStrictEqual(ok(data))
    expect(parse(array(unknown), [data])[0]).toBe(data)
    expect(parse(pipe(unknown, unknown), data)).toBe(data)
  })
})

describe('literal', () => {
  test('accepts each of its values and nothing that merely coerces to one', () => {
    const symbol = Symbol('s')
    const values = ['1', 2, 3n, true, null, undefined, symbol] as const
    const parser = literal(...values)
    for (const value of values) expect(parse(parser, value)).toBe(value)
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
    expect(parse(literal(NaN), NaN)).toBeNaN()
    expect(parse(literal(0), -0)).toBe(-0)
  })
})

test('an empty choice explains why no input matches', () => {
  expect(() => parse(literal(), undefined)).toThrow('no alternatives')
  expect(() => parse(union(), 1)).toThrow('no alternatives')
  expect(() => parse(tagged('type', {}), {})).toThrow('type: no alternatives')
})

describe('pipe', () => {
  test.each([
    [2, fail('expected string')],
    ['abc', fail('expected number')],
    ['0', fail('expected positive')],
    ['2', ok(2)],
  ] as const)(
    'regrouping steps or inserting an identity preserves the result for %j',
    (input, expected) => {
      const convert = (value: unknown) => number(Number(value))
      const positive = check(number, (n) => n > 0, 'expected positive')
      const parser = pipe(pipe(string, convert), positive)
      expect(parser(input)).toStrictEqual(expected)
      expect(pipe(string, pipe(convert, positive))(input)).toStrictEqual(expected)
      expect(pipe(unknown, parser)(input)).toStrictEqual(expected)
      expect(pipe(parser, unknown)(input)).toStrictEqual(expected)
    },
  )

  test('runs the next step once for each success', () => {
    const received: string[] = []
    const parser = pipe(string, (value) => {
      received.push(value)
      return ok(value.length)
    })
    expect(parser(1)).toStrictEqual(fail('expected string'))
    expect(parser('abc')).toStrictEqual(ok(3))
    expect(received).toStrictEqual(['abc'])
  })

  test('a cross-field check can blame a nested key', () => {
    const range = pipe(object({ min: number, max: number }), (r) =>
      r.min <= r.max ? ok(r) : fail('must be at least min', ['max']),
    )
    expect(parse(range, { min: 1, max: 2 })).toStrictEqual({ min: 1, max: 2 })
    expect(issuesOf(array(range)([{ min: 2, max: 1 }]))).toStrictEqual([
      issue('must be at least min', 0, 'max'),
    ])
  })
})

describe('union', () => {
  test.each([0, 1, 2])('stops at the first match after %i rejections', (first) => {
    const calls: number[] = []
    const choices = [0, 1, 2].map((i) => (value: unknown) => {
      calls.push(i)
      return i < first ? { issues: [] } : ok([i, value])
    })
    expect(union(...choices)('a')).toStrictEqual(ok([first, 'a']))
    expect(calls).toStrictEqual([0, 1, 2].slice(0, first + 1))
  })

  test('reports the issues of every member in order, with their paths', () => {
    expect(issuesOf(union(string, object({ a: number, b: number }))({ a: 'x' }))).toStrictEqual([
      issue('expected string'),
      issue('expected number', 'a'),
      issue('missing key', 'b'),
    ])
  })
})

const numericText = pipe(string, (s) => ok(Number(s)))

describe('array', () => {
  test('parses every item', () => {
    expect(parse(array(numericText), ['1', '2'])).toStrictEqual([1, 2])
    expect(parse(array(string), [])).toStrictEqual([])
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
    expect(parse(array(number), runInNewContext('[1, 2]'))).toStrictEqual([1, 2])
  })

  test('reads a hole as undefined', () => {
    const sparse = [1, , 3]
    expect(issuesOf(array(number)(sparse))).toStrictEqual([issue('expected number', 1)])
    expect(parse(array(unknown), sparse)).toStrictEqual([1, undefined, 3])
  })
})

describe('data for translation', () => {
  const data = { code: 'min length', values: [8] }
  const located = { message: 'expected 8+ characters', ...data }

  test('reusing a path cannot move a reported issue', () => {
    const path = ['password']
    const failure = fail(located.message, path, data)
    const password = check(string, () => false, located.message, path, data)
    const result = password('')
    path[0] = 'name'
    for (const rejected of [failure, result, password('')])
      expect(issuesOf(rejected)).toStrictEqual([{ ...located, path: ['password'] }])
  })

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
    expect(parse(pair, ['a', 1])).toStrictEqual(['a', 1])
    expect(parse(tuple(), [])).toStrictEqual([])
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
  test.each(['strict', true, null, number])('rejects invalid unknownKeys (%#)', (option) => {
    expect(() => object({}, option as any)).toThrow(new TypeError("expected 'strip'"))
  })

  test.each([{}, null, { optional: true }])('rejects invalid fields (%#)', (field) => {
    expect(() => object({ a: field as any })).toThrow(new TypeError('expected parser'))
  })

  test('parses every key and returns only the parsed values', () => {
    const parser = object({ a: numericText, b: boolean })
    expect(parser({ b: true, a: '1' })).toStrictEqual(ok({ a: 1, b: true }))
    expect(parse(object({}), {})).toStrictEqual({})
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
    expect(parse(parser, { a: 1, x: 1, toString: 1 })).toStrictEqual({ a: 1 })
    expect(issuesOf(parser({ b: 'x', x: 1 }))).toStrictEqual([
      issue('expected number', 'b'),
      issue('missing key', 'a'),
    ])
  })

  test("'strip' does not reach into nested objects", () => {
    const parser = object({ a: object({}) }, 'strip')
    expect(parser({ a: { x: 1 }, y: 1 })).toStrictEqual(fail('unexpected key', ['a', 'x']))
  })

  test.each([undefined, 'strip'] as const)('distinguishes undefined from omission (%s)', (mode) => {
    const maybe = union(number, literal(undefined))
    expect(object({ a: maybe }, mode)({})).toStrictEqual(fail('missing key', ['a']))
    expect(object({ a: optional(maybe) }, mode)({})).toStrictEqual(ok({}))
    for (const field of [maybe, optional(maybe)]) {
      const parser = object({ a: field }, mode)
      expect(parser({ a: undefined })).toStrictEqual(ok({ a: undefined }))
      expect(parser({ a: 1 })).toStrictEqual(ok({ a: 1 }))
    }
    for (const field of [number, optional(number)]) {
      const parser = object({ a: field }, mode)
      expect(parser({ a: undefined })).toStrictEqual(fail('expected number', ['a']))
      expect(parser({ a: 'x' })).toStrictEqual(fail('expected number', ['a']))
    }
  })

  test.each([
    ['absent', {}],
    ['hidden', Object.defineProperty({}, 'a', { value: 1 })],
    ['inherited', Object.create({ __proto__: null, a: 1 })],
  ])('skips the field parser when a key is %s', (_, input) => {
    const unexpected = () => {
      throw new Error('read a missing key')
    }
    for (const mode of [undefined, 'strip'] as const) {
      expect(object({ a: unexpected }, mode)(input)).toStrictEqual(fail('missing key', ['a']))
      expect(object({ a: optional(unexpected) }, mode)(input)).toStrictEqual(ok({}))
    }
  })

  test.each([number, string])('object and record read each present field once (%#)', (field) => {
    const shape = { a: field, b: optional(field), ['__proto__']: field, toString: field }
    const keys = Object.keys(shape)
    for (const parser of [object(shape), object(shape, 'strip'), record(field)]) {
      const input = {}
      const reads: string[] = []
      for (const key of keys)
        Object.defineProperty(input, key, { enumerable: true, get: () => reads.push(key) })
      parser(input)
      expect(reads.toSorted()).toEqual(keys.toSorted())
    }
  })

  test('a callable field stays required even if it has an optional property', () => {
    const field = Object.assign((input: unknown) => string(input), { optional: number })
    const parser = object({ a: field })
    expect(parser({})).toStrictEqual(fail('missing key', ['a']))
    expect(parser({ a: 1 })).toStrictEqual(fail('expected string', ['a']))
    expect(parser({ a: 'x' })).toStrictEqual(ok({ a: 'x' }))
  })

  test('ignores symbol and non-enumerable keys in the input', () => {
    const input = Object.defineProperty({ a: 1, [Symbol('s')]: 1 }, 'hidden', { value: 1 })
    expect(parse(object({ a: number }), input)).toStrictEqual({ a: 1 })
    expect(parse(record(number), input)).toStrictEqual({ __proto__: null, a: 1 })
  })

  test('rejects symbol keys in the shape when called from JavaScript', () => {
    const shape: Record<string, Parser> = { name: string, [Symbol('id')]: number }
    expect(() => object(shape)).toThrow(new TypeError('expected string key'))
  })

  test('declared string keys are checked even if hidden on the shape', () => {
    const shape = Object.defineProperty({ id: number }, 'id', { enumerable: false })
    const parser = object(shape)
    expect(parser({})).toStrictEqual(fail('missing key', ['id']))
    expect(parser({ id: 'x' })).toStrictEqual(fail('expected number', ['id']))
    expect(parser({ id: 1 })).toStrictEqual(ok({ id: 1 }))
  })

  test('changing the shape afterwards does not change the parser', () => {
    const shape: Record<string, Parser> = { a: number }
    const parser = object(shape)
    shape.b = number
    expect(parse(parser, { a: 1 })).toStrictEqual({ a: 1 })
  })
})

describe('record', () => {
  test('accepts any keys and parses every value', () => {
    const result = parse(record(numericText), { a: '1', b: '2' })
    expect(result).toStrictEqual({ __proto__: null, a: 1, b: 2 })
    expect(parse(record(string), {})).toStrictEqual({ __proto__: null })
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
      expect(parser(input)).toStrictEqual(fail('expected object'))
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
      expect(parser(input)).toStrictEqual(fail('expected plain object'))
  })

  test.each(parsers)('%s accepts null-prototype and cross-realm objects', (kind, parser) => {
    const prototype = kind === 'record' ? null : Object.prototype
    for (const input of [
      { __proto__: null, a: 1 },
      runInNewContext('({ a: 1 })'),
      runInNewContext('({ __proto__: null, a: 1 })'),
    ]) {
      const result = parse(parser, input)
      expect(Object.getPrototypeOf(result)).toBe(prototype)
      expect(Object.entries(result)).toEqual([['a', 1]])
    }
  })
})

describe('keys that also exist on Object.prototype', () => {
  const names = Object.getOwnPropertyNames(Object.prototype)

  test.each(names)('%s is an ordinary key in a shape', (name) => {
    const parser = object({ [name]: number, other: number })
    const input = Object.freeze({ [name]: 1, other: 2 })
    const result = parse(parser, input)
    expect(Object.entries(result)).toEqual(Object.entries(input))
    expect(Object.getPrototypeOf(result)).toBeNull()

    expect(parser({ other: 2 })).toStrictEqual(fail('missing key', [name]))
    expect(parser({ [name]: {}, other: 2 })).toStrictEqual(fail('expected number', [name]))
  })

  test.each(names)('%s is an ordinary optional key in a shape', (name) => {
    const parser = object({ [name]: optional(number) })
    const result = parse(parser, {})
    expect(Object.keys(result)).toEqual([])
    expect(result[name]).toBeUndefined()
    expect(parse(parser, { [name]: 42 })[name]).toBe(42)
  })

  test.each(names)('%s is an ordinary unexpected key in the input', (name) => {
    const input = { [name]: { admin: true } }
    expect(object({})(input)).toStrictEqual(fail('unexpected key', [name]))

    const stripped = parse(object({}, 'strip'), input)
    expect(Object.keys(stripped)).toEqual([])
    expect(Object.getPrototypeOf(stripped)).toBe(Object.prototype)
  })

  test.each(names)('%s is an ordinary key in a record', (name) => {
    expect(parse(record(number), {})[name]).toBeUndefined()
    const input = Object.freeze({ a: 1, [name]: Object.freeze({ admin: true }), b: 2 })
    const result = parse(record(unknown), input)
    expect(Object.entries(result)).toEqual(Object.entries(input))
    expect(Object.getPrototypeOf(result)).toBeNull()
  })
})

describe('polluted Object.prototype', () => {
  test('an inherited issues property cannot turn a success into a failure', () => {
    const result = withPollutedPrototype('issues', [issue('inherited')], () =>
      parse(object({ value: unknown }), { value: undefined }),
    )
    expect(result).toStrictEqual({ value: undefined })
  })

  test.each([undefined, 'strip'] as const)('an inherited key stays missing (%s)', (mode) => {
    const result = withPollutedPrototype('a', 1, () => object({ a: number }, mode)({}))
    expect(result).toStrictEqual(fail('missing key', ['a']))
  })

  test('an inherited key is neither unexpected nor copied', () => {
    const parser = object({ a: number, polluted: optional(string) })
    withPollutedPrototype('polluted', 1, () => {
      expect(parse(object({ a: number }), { a: 1 })).toStrictEqual({ a: 1 })
      const result = parse(parser, { a: 1 })
      expect(result.polluted).toBeUndefined()
      expect(result).toStrictEqual({ __proto__: null, a: 1 })
      expect(parse(record(number), { a: 1 })).toStrictEqual({ __proto__: null, a: 1 })
    })
  })

  test('an inherited parser does not make an unknown key acceptable', () => {
    const result = withPollutedPrototype('b', unknown, () => object({ a: number })({ a: 1, b: 2 }))
    expect(issuesOf(result)).toStrictEqual([issue('unexpected key', 'b')])
  })
})

describe('parsers written by users', () => {
  const same = (value: unknown) => value
  const wrappers: [
    name: string,
    wrap: (parser: Parser) => Parser,
    shape: (value: unknown) => unknown,
    path: PropertyKey[],
  ][] = [
    ['array', array, (x) => [x], [0]],
    ['tuple', (p) => tuple(p), (x) => [x], [0]],
    ['object', (p) => object({ a: p }), (x) => ({ a: x }), ['a']],
    ['optional', (p) => object({ b: optional(p) }), (x) => ({ b: x }), ['b']],
    ['record', record, (x) => ({ __proto__: null, k: x }), ['k']],
    ['union', (p) => union(p), same, []],
    ['pipe first', (p) => pipe(p, unknown), same, []],
    ['pipe next', (p) => pipe(unknown, p), same, []],
    ['check', (p) => check(p, () => true, 'no'), same, []],
    ['tagged', (p) => tagged('type', { a: p }), same, []],
    ['standard', standard, same, []],
    ['validate', (p) => standard(p)['~standard'].validate, same, []],
  ]

  const consumers: [string, (parser: Parser) => unknown][] = wrappers.map(([name, wrap, shape]) => [
    name,
    (p) => wrap(p)(shape({ type: 'a' })),
  ])
  consumers.push(
    ['parse', (p) => parse(p, 1)],
    ['union with fallback', (p) => union(p, unknown)(1)],
  )

  describe.each(consumers)('%s', (_, run) => {
    test.each([
      undefined,
      null,
      1,
      {},
      { value: undefined },
      Promise.resolve(ok(1)),
      { __proto__: ok(undefined) },
    ])('rejects a result without its own issues key (%#)', (raw) => {
      expect(() => run(() => raw as any)).toThrow(TypeError)
    })

    test('propagates the original exception', () => {
      const error = new Error('mine')
      const throws = (): never => {
        throw error
      }
      expect(thrownBy(() => run(throws))).toBe(error)
    })
  })

  test('a result with its own issues key needs no prototype', () => {
    const parser = () => ({ __proto__: null, value: 1, issues: undefined })
    expect(parse(parser, 0)).toBe(1)
  })

  test('a parser returning an object with every key except issues is rejected', () => {
    const result = new Proxy({}, { has: (_, key) => key !== 'issues' })
    expect(() => parse(() => result as any, 0)).toThrow(new TypeError('expected result'))
  })

  const key = Symbol('key')
  const failure = (...path: PropertyKey[]) => ({
    issues: [
      { ...issue('short', ...path, key), code: 'min length', values: [8] },
      { ...issue('code only', ...path, 'x'), code: '' },
      { ...issue('values only', ...path), values: [] },
    ],
  })

  describe.each(wrappers)('%s around', (_outer, outer, outside, prefix) => {
    test.each(wrappers)(
      '%s preserves values and prefixes only issue paths',
      (_inner, inner, inside, path) => {
        const leaf = { type: 'a' }
        // A hidden tag selects the outer branch without adding a key for inner objects or records.
        const input = outside(Object.defineProperty(inside(leaf), 'type', { value: 'a' }))
        const wrap = (parser: Parser) => outer(inner(parser))
        for (const value of [undefined, fail('data')]) {
          const parser = wrap((received) => {
            expect(received).toBe(leaf)
            return ok(value)
          })
          expect(parser(input)).toStrictEqual(ok(outside(inside(value))))
        }
        expect(wrap(() => ({ issues: [] }))(input)).toStrictEqual({ issues: [] })
        const shared = failure()
        const reject = wrap(() => shared)
        for (let i = 0; i < 2; i++) expect(reject(input)).toStrictEqual(failure(...prefix, ...path))
        expect(shared).toStrictEqual(failure())
      },
    )
  })

  test('one Fail can be returned for several items of the same input', () => {
    const shared = fail('no')
    expect(issuesOf(array(() => shared)([0, 0]))).toStrictEqual([issue('no', 0), issue('no', 1)])
  })

  test('recursive schemas refer to themselves by name', () => {
    type Tree = { value: number; children: Tree[] }
    const tree = (input: unknown): Result<Tree> => node(input)
    const node = object({ value: number, children: array(tree) })

    const input = { value: 1, children: [{ value: 2, children: [{ value: 3, children: [] }] }] }
    expect(parse(tree, input)).toStrictEqual(input)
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
    expect(parse(even, 2)).toBe(2)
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
  ])('rejects if an untyped predicate returns %s', (_, predicate) => {
    expect(issuesOf(check(string, predicate as () => boolean, 'rejected')('x'))).toStrictEqual([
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
  const Arrays: Parser = array((input) => Arrays(input))
  const nest = (depth: number, wrap: (inner: unknown) => unknown, innermost: unknown) => {
    let value = innermost
    for (let i = 1; i < depth; i++) value = wrap(value)
    return value
  }

  const Tuples: Parser = (input) =>
    Array.isArray(input) && input.length > 0 ? tuple(Tuples)(input) : tuple()(input)
  const Objects: Parser = object({ a: optional((input) => Objects(input)) })
  const Records: Parser = record((input) => Records(input))
  test.each<[string, Parser, (inner: unknown) => unknown, unknown]>([
    ['arrays', Arrays, (inner) => [inner], []],
    ['tuples', Tuples, (inner) => [inner], []],
    ['objects', Objects, (inner) => ({ a: inner }), {}],
    ['records', Records, (inner) => ({ a: inner }), {}],
  ])('500 %s are accepted and 501 are not', (_, parser, wrap, innermost) => {
    const accepted = nest(500, wrap, innermost)
    expect(parse(parser, accepted)).toEqual(accepted)
    const issues = issuesOf(parser(nest(501, wrap, innermost)))
    expect(issues.map(({ message }) => message)).toContain('nested too deeply')
    // The limit must not stay in force for the next input.
    expect(parse(parser, accepted)).toEqual(accepted)
  })

  test('it is depth that counts, not the number of containers', () => {
    const wide = Array.from({ length: 2_000 }, () => [])
    expect(parse(Arrays, wide)).toEqual(wide)
  })

  test('input that contains itself is rejected, however often it does', () => {
    const cyclic: unknown[] = []
    cyclic.push(cyclic, cyclic)
    let calls = 0
    const Either: Parser = union(
      array((input) => {
        if (++calls > 100_000) throw new Error('too many calls')
        return Either(input)
      }),
      array((input) => Either(input)),
    )
    expect(issuesOf(Arrays(cyclic))[0]!.message).toBe('nested too deeply')
    expect(Either(cyclic).issues).toBeDefined()
  })

  test('a parser that throws does not use up any depth', () => {
    const Throwing: Parser = array((input) => {
      if (input === 'throw') throw new Error('mine')
      return Throwing(input)
    })
    for (let i = 0; i < 3; i++)
      expect(() => Throwing(nest(400, (inner) => [inner], ['throw']))).toThrow('mine')
    expect(Throwing(nest(500, (inner) => [inner], [])).issues).toBeUndefined()
  })
})

test('process.env is not a plain object, but a copy of it is', () => {
  expect(record(string)(process.env).issues).toBeDefined()
  expect(parse(record(string), { ...process.env })).toEqual({ ...process.env })
})

test('a parser returning hundreds of thousands of issues does not overflow the stack', () => {
  const huge = { issues: new Array<Issue>(250_000).fill(issue('x')) }
  expect(issuesOf(union(() => huge, number)('x'))).toHaveLength(250_001)
  expect(issuesOf(array(() => huge)([1]))).toHaveLength(100)
})

describe('parse', () => {
  test('returns the parsed value', () => {
    expect(parse(numericText, '1')).toBe(1)
    expect(parse(unknown, undefined)).toBe(undefined)
  })

  test('throws a TypeError listing every issue, with the Fail as its cause', () => {
    const failure = {
      issues: [
        issue('at the root'),
        issue('nested', 'a', 0, 'b'),
        issue('symbolic', Symbol('s'), 'c'),
      ],
    }
    const error = thrownBy(() => parse(() => failure, 1)) as TypeError
    expect(error).toBeInstanceOf(TypeError)
    expect(error.message).toBe('at the root\na.0.b: nested\nSymbol(s).c: symbolic')
    expect(error.cause).toBe(failure)
  })

  test('throws even when the Fail has no issues', () => {
    expect(thrownBy(() => parse(() => ({ issues: [] }), 1))).toBeInstanceOf(TypeError)
  })
})
