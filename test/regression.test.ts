import { afterEach, describe, expect, test, vi } from 'vitest'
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

describe('input that is nested too deeply does not affect what is beside it', () => {
  const Deep: Parser<unknown> = array((input) => Deep(input))
  const nest = (depth: number, innermost = ''): unknown =>
    JSON.parse('['.repeat(depth) + innermost + ']'.repeat(depth))

  test('whatever the order of the keys, once a union has moved on', () => {
    const parser = object({ a: union(Deep, unknown), b: array(number) })
    const a = nest(501)
    expect(parser({ b: [1], a })).toEqual({ a, b: [1] })
    expect(parser({ a, b: [1] })).toEqual({ a, b: [1] })
  })

  test('once a function has replaced the Fail', () => {
    const orNull: Parser<unknown> = (input) => {
      const result = Deep(input)
      return result instanceof Fail ? null : result
    }
    expect(tuple(orNull, array(number))([nest(501), [1]])).toEqual([null, [1]])
  })

  test('so a union inside a container can move on to another container', () => {
    const parser = object({ a: union(Deep, array(unknown)) })
    expect(parser({ a: nest(501) })).toEqual({ a: nest(501) })
  })

  test('so only the value at fault has an issue', () => {
    const result = tuple(Deep, array(number))([nest(501), [1]])
    expect((result as Fail).issues.map(({ path }) => path[0])).toEqual([0])
  })

  test('and a primitive inside the 500th container is not too deep', () => {
    const Numbers: Parser<unknown> = union(
      array((input) => Numbers(input)),
      number,
    )
    const input = [nest(499, Array(200).fill(1).join()), [1]]
    expect(tuple(Numbers, array(number))(input)).toEqual(input)
    expect((Deep(nest(500, '1')) as Fail).issues[0]!.message).toBe('expected array')
    expect((Deep(nest(500, 'null')) as Fail).issues[0]!.message).toBe('expected array')
  })
})

describe('input with more than 100 containers that are too deep', () => {
  const Deep: Parser<unknown> = array((input) => Deep(input))
  const parser = object({ a: array(union(Deep, unknown)), b: number })
  // The two containers outside it make each one too deep by one.
  const deep: unknown = JSON.parse('['.repeat(499) + ']'.repeat(499))
  const tooDeep = new Fail([{ message: 'nested too deeply', path: [] }])

  test('is rejected, whatever the order of the keys and whatever a union would accept', () => {
    const a = Array(100).fill(deep)
    expect(parser({ a, b: 1 })).toEqual({ a, b: 1 })
    const more = [...a, deep]
    expect(parser({ a: more, b: 1 })).toEqual(tooDeep)
    expect(parser({ b: 1, a: more })).toEqual(tooDeep)
    // They must not count towards the next input.
    expect(parser({ a, b: 1 })).toEqual({ a, b: 1 })
  })

  test('but 100 are allowed even in the first input that a program parses', async () => {
    vi.resetModules()
    const fresh = await import('../src/index.ts')
    const Fresh: Parser<unknown> = fresh.array((input) => Fresh(input))
    const input = [Array(100).fill(deep)]
    expect(fresh.array(fresh.array(fresh.union(Fresh, fresh.unknown)))(input)).toEqual(input)
  })

  test('is rejected quickly when it contains itself twice', () => {
    const cyclic: unknown[] = []
    cyclic.push(cyclic, cyclic)
    let calls = 0
    const Any: Parser<unknown> = union(
      array((input) => {
        if (++calls > 100_000) throw new Error('too many calls')
        return Any(input)
      }),
      unknown,
    )
    expect(array(Any)([cyclic])).toEqual(tooDeep)
  })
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

test('an inherited setter does not swallow a key', () => {
  let result: unknown
  withInherited('foo', { get: () => 0, set: () => {} }, () => {
    result = object({ foo: number })({ foo: 1 })
  })
  expect(Object.entries(result as object)).toEqual([['foo', 1]])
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
