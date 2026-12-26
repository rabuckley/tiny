import { afterEach, expect, test, vi } from 'vitest'
import {
  array,
  Fail,
  fail,
  literal,
  number,
  object,
  optional,
  parse,
  pipe,
  record,
  string,
  tuple,
  union,
  unknown,
  type Issue,
  type Parser,
} from '../src/index.ts'

afterEach(() => vi.resetModules())

test('a required key that is own but not enumerable is missing, not silently absent', () => {
  const input = Object.defineProperty({}, 'a', { value: 1, enumerable: false })
  expect(object({ a: number })(input)).toEqual(new Fail([{ message: 'missing key', path: ['a'] }]))
})

test('a key deleted and restored by another parser mid-parse cannot go missing from the output', () => {
  const input: Record<string, unknown> = { a: 1, b: 2, c: 3 }
  const drop = pipe(number, (n) => (delete input.b, n))
  const restore = pipe(number, (n) => ((input.b = 2), n))
  const result = object({ a: drop, b: number, c: restore })(input)
  expect(result instanceof Fail || 'b' in result).toBe(true)
})

test('a tuple whose input shrinks mid-parse does not succeed with too few elements', () => {
  const input = [0, 1]
  const shrink: Parser<number> = (value) => (input.pop(), number(value))
  expect(tuple(shrink, number)(input)).toBeInstanceOf(Fail)
})

test('elements added mid-parse are not visited', () => {
  const input = [0, 1]
  const grow: Parser<number> = (value) => (input.length < 50 && input.push(9), number(value))
  expect(tuple(grow, number)(input)).toEqual([0, 1])
  const again = [0, 1]
  expect(array(pipe(number, (n) => (again.length < 50 && again.push(9), n)))(again)).toEqual([0, 1])
})

test('a union reads only the issues present when each member fails', () => {
  const first = { message: 'first', path: [] }
  const issues: Issue[] = []
  Object.defineProperty(issues, 0, {
    get() {
      issues.push({ message: 'late', path: [] })
      return first
    },
  })
  const parser = union(
    () => new Fail(issues),
    () => fail('second'),
  )
  expect(parser(0)).toStrictEqual(new Fail([first, { message: 'second', path: [] }]))
})

test('an issue whose fields are getters keeps them inside a container', () => {
  class Custom {
    get message() {
      return 'expected 8+ characters'
    }
    get path() {
      return ['b']
    }
    get code() {
      return 'min length'
    }
    get values() {
      return [8]
    }
  }
  const custom: Parser<string> = () => new Fail([new Custom()])
  const parser = object({ a: custom })
  expect((parser({ a: 1 }) as Fail).issues).toStrictEqual([
    { message: 'expected 8+ characters', path: ['a', 'b'], code: 'min length', values: [8] },
  ])
  expect(() => parse(parser, { a: 1 })).toThrow('a.b: expected 8+ characters')
})

test('containers report their first 100 issues, or fewer if the paths are long', () => {
  const nested: Parser<unknown> = (input) => array(nested)(input)
  const issuesAt = (depth: number) => {
    const input = JSON.parse('['.repeat(depth) + '0,'.repeat(10_000) + '0' + ']'.repeat(depth))
    return (nested(input) as Fail).issues
  }
  expect(issuesAt(10).map(({ path }) => path.at(-1))).toEqual([...Array(100).keys()])
  expect(issuesAt(100).map(({ path }) => path.at(-1))).toEqual([...Array(12).keys()])
  expect(issuesAt(500).map(({ path }) => path.at(-1))).toEqual([...Array(3).keys()])
  // Each issue costs 9 * 111 + 1 = 1,000, so 10 of them reach the limit of 10,000 exactly.
  const long = fail('long', Array(111).fill('k'))
  expect(
    (record(() => long)(Object.fromEntries([...'abcdefghijkl'].map((k) => [k, 0]))) as Fail).issues,
  ).toHaveLength(10)
  const far = fail('far', Array(20_000).fill('k'))
  expect((array(() => far)([0, 0]) as Fail).issues).toHaveLength(1)
})

test('a long key is not repeated for a hundred issues', () => {
  const key = 'k'.repeat(1_000_000)
  const input = { [key]: Array(200).fill('x') }
  expect(() => parse(record(array(number)), input)).toThrow(TypeError)
  expect((record(array(number))(input) as Fail).issues).toHaveLength(1)
})

test("the length of keys does not hide a container's own issues", () => {
  const keys = Array.from({ length: 50 }, (_, i) => 'k'.repeat(1_000) + i)
  const input = Object.fromEntries(keys.map((key) => [key, 0]))
  expect((object({})(input) as Fail).issues.map(({ path }) => path[0])).toEqual(keys)
})

test('many deep branches side by side are rejected quickly', () => {
  const nested: Parser<unknown> = (input) => array(nested)(input)
  const branch = '['.repeat(450) + '0,'.repeat(100) + '0' + ']'.repeat(450)
  const input = JSON.parse(`[${Array(200).fill(branch).join()}]`)
  const start = performance.now()
  expect(nested(input)).toBeInstanceOf(Fail)
  // Takes several seconds if the length of paths does not count towards the limit.
  expect(performance.now() - start).toBeLessThan(1_500)
})

test('a union moves on to its next member when one is nested too deeply', () => {
  const Deep: Parser<unknown> = array((input) => Deep(input))
  const deepOrOne = union(
    Deep,
    pipe(unknown, () => 1),
  )
  const nest = (depth: number): unknown => JSON.parse('['.repeat(depth) + ']'.repeat(depth))
  expect(deepOrOne(nest(500))).toEqual(nest(500))
  expect(pipe(deepOrOne, number)(nest(500))).toBeInstanceOf(Fail)
  // The README documents this. Without the limit, `Deep` would accept.
  expect(deepOrOne(nest(501))).toBe(1)
  expect(pipe(deepOrOne, number)(nest(501))).toBe(1)
})

test('keys named like the members of Object.prototype do not make a large record slow', () => {
  const entries = Array.from({ length: 200_000 }, (_, i) => [`k${i}`, 0] as const)
  const names = Object.getOwnPropertyNames(Object.prototype).map((name) => [name, 0] as const)
  const time = (input: unknown) => {
    const start = performance.now()
    expect(record(number)(input)).not.toBeInstanceOf(Fail)
    return performance.now() - start
  }
  const plain = Object.fromEntries(entries)
  const inherited = Object.fromEntries([...entries, ...names])
  time(plain)
  // Copying the output for each name would take over ten times as long.
  expect(time(inherited)).toBeLessThan(8 * time(plain))
})

/** Stands in for freezing `Object.prototype`, which cannot be undone. */
const withInherited = (key: string, descriptor: PropertyDescriptor, body: () => void) => {
  const original = Object.getOwnPropertyDescriptor(Object.prototype, key)
  Object.defineProperty(Object.prototype, key, { ...descriptor, configurable: true })
  try {
    body()
  } finally {
    if (original) Object.defineProperty(Object.prototype, key, original)
    else delete (Object.prototype as any)[key]
  }
}

test('an inherited read-only property, as when Object.prototype is frozen, does not block a key', () => {
  let result: unknown
  withInherited('toString', { value: Object.prototype.toString, writable: false }, () => {
    result = record(string)(JSON.parse('{"toString":"x"}'))
  })
  expect(Object.entries(result as object)).toEqual([['toString', 'x']])
})

test.each([
  { get: () => 0, set: () => {} },
  { value: 0, writable: false },
])('a parser handles inherited properties added and removed between calls (%#)', (descriptor) => {
  const parser = object({ foo: number })
  const input = { foo: 1 }
  expect(Object.getPrototypeOf(parse(parser, input))).toBe(Object.prototype)
  withInherited('foo', descriptor, () => {
    const result = parse(parser, input)
    expect(Object.getPrototypeOf(result)).toBeNull()
    expect(Object.entries(result)).toEqual([['foo', 1]])
  })
  expect(Object.getPrototypeOf(parse(parser, input))).toBe(Object.prototype)
})

test('a later replacement of hasOwnProperty cannot change which keys are parsed', () => {
  const parser = object({ hasOwnProperty: number, id: number })
  let result: unknown
  withInherited('hasOwnProperty', { value: () => false }, () => {
    result = parser({ hasOwnProperty: 1, id: 2 })
  })
  expect(result).toStrictEqual({ __proto__: null, hasOwnProperty: 1, id: 2 })
})

test('an inherited key added during parsing cannot satisfy a missing field', () => {
  const parser = object({ a: number, late: number })
  try {
    const input = {
      get a() {
        Object.defineProperty(Object.prototype, 'late', { value: 1, configurable: true })
        return 2
      },
    }
    expect(parser(input)).toEqual(fail('missing key', ['late']))
  } finally {
    delete (Object.prototype as { late?: number }).late
  }
})

test('a failure from another installed copy of the library is still a failure', async () => {
  vi.resetModules()
  const other = await import('../src/index.ts')
  expect(other.string).not.toBe(string)
  expect(object({ email: other.string })({ email: 42 })).toBeInstanceOf(Fail)
  expect(() => parse(other.string, 42)).toThrow('expected string')
  expect(object({ a: optional(literal(1)) })({ a: 1 })).toEqual({ a: 1 })
})

test('the shared class is registered under a name that must not change between versions', () => {
  expect((globalThis as any)[Symbol.for('tiny.Fail')]).toBe(Fail)
})
