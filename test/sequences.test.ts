import assert from 'node:assert/strict'
import { expect, test } from 'vitest'
import {
  array,
  fail,
  type Issue,
  number,
  object,
  ok,
  optional,
  type Parser,
  pipe,
  string,
  tuple,
  union,
  unknown,
} from '../src/index.ts'
import { finite, patterns, sequencesOf } from '../testing/index.ts'

test.each(['array', 'tuple'])('%s reads holes as undefined and keeps every position', (kind) => {
  const slots = sequencesOf(finite('own', 'hole', 'undefined', 'inherited'))
  for (const row of slots.through(3)) {
    const prototype = Object.create(Array.prototype)
    const input = new Array<number | undefined>(row.length)
    Object.setPrototypeOf(input, prototype)
    for (const [i, slot] of row.entries()) {
      if (slot === 'own') input[i] = i
      if (slot === 'undefined') input[i] = undefined
      if (slot === 'inherited') prototype[i] = i
    }

    const items = (parser: Parser) =>
      kind === 'array' ? array(parser) : tuple(...row.map(() => parser))
    const expected = row.map((slot, i) => (slot === 'own' ? i : undefined))
    const issues = row.flatMap((slot, i) =>
      slot === 'own' ? [] : [{ message: 'expected number', path: [i] }],
    )
    assert.deepStrictEqual(
      items(number)(input),
      issues.length > 0 ? { issues } : ok(expected),
      row.join(', '),
    )
    assert.deepStrictEqual(items(unknown)(input), ok(expected), row.join(', '))
  }
})

for (const [name, parser] of [
  ['array', array(unknown)],
  ['tuple', tuple(unknown, unknown, unknown)],
] as const) {
  test(`${name} reads non-enumerable own indices without invoking inherited getters`, () => {
    const prototype = Object.create(Array.prototype, {
      1: {
        get() {
          throw new Error('read an inherited index')
        },
      },
    })
    const input = Object.setPrototypeOf(new Array(3), prototype)
    Object.defineProperty(input, 0, { value: 42 })
    Object.defineProperty(input, 2, { get: () => 7 })
    expect(parser(input)).toStrictEqual(ok([42, undefined, 7]))
  })
}

test('each occurrence of a shared object gets its own parser, output and issue path', () => {
  const parsers = {
    read: object({ x: number }),
    increment: object({ x: pipe(number, (x) => ok(x + 1)) }),
    reject: object({ x: string }),
  }
  const choices = sequencesOf(finite('read', 'increment', 'reject'))
  const values = [10, 20, 30]
  const aliases = patterns({ maxDistinct: values.length })

  for (const rules of choices.through(5)) {
    const parse = tuple(...rules.map((rule) => parsers[rule]))
    const issues = rules.flatMap((rule, i) =>
      rule === 'reject' ? [{ message: 'expected string', path: [i, 'x'] }] : [],
    )
    for (const slots of aliases.ofLength(rules.length)) {
      const pool = values.map((x) => Object.freeze({ x }))
      const input = slots.map((slot) => pool[slot]!)
      const result = parse(input)
      const history = rules.map((rule, i) => `${rule}(${slots[i]})`).join(' → ')
      if (issues.length > 0) {
        assert.deepStrictEqual(result, { issues }, history)
      } else {
        const expected = input.map(({ x }, i) => ({ x: rules[i] === 'increment' ? x + 1 : x }))
        assert.deepStrictEqual(result, ok(expected), history)
        assert.equal(new Set([...pool, ...result.value]).size, pool.length + input.length, history)
      }
    }
  }
})

test('a failed, cyclic or throwing parse leaves shared inputs reusable', () => {
  const recursive: Parser = array((value) => recursive(value))
  const fallback = union(
    recursive,
    pipe(array(unknown), () => ok('fallback')),
  )
  const parse = tuple(fallback, recursive)
  const both = tuple(fallback, fallback)
  const error = new Error('unreadable')
  const calls = sequencesOf(finite('valid', 'invalid', 'cycle', 'throw'))
  for (const history of calls.ofLength(3)) {
    const branch: unknown[] = []
    const input = [branch, branch]
    const unreadable = Object.defineProperty([0], 0, {
      get() {
        throw error
      },
    })
    const context = history.join(' → ')
    for (const call of history) {
      switch (call) {
        case 'valid':
          branch[0] = []
          assert.deepStrictEqual(parse(input), ok([[[]], [[]]]), context)
          break
        case 'invalid':
          branch[0] = 0
          assert.deepStrictEqual(parse(input), fail('expected array', [1, 0]), context)
          break
        case 'cycle':
          branch[0] = branch
          assert.deepStrictEqual(parse(input), fail('nested too deeply', [1, 0]), context)
          assert.deepStrictEqual(both(input), ok(['fallback', 'fallback']), context)
          break
        case 'throw':
          branch[0] = unreadable
          assert.throws(
            () => parse(input),
            (cause) => cause === error,
            context,
          )
          break
      }
    }
  }
})

test('required and optional keys distinguish absence from an own undefined value', () => {
  const keys = ['ordinary', 'toString', '__proto__']
  const fields = sequencesOf(finite('present', 'undefined', 'hidden', 'inherited', 'absent'))
  for (const required of sequencesOf(finite(true, false)).ofLength(keys.length)) {
    const shape = Object.fromEntries(
      keys.map((key, i) => [key, required[i]! ? number : optional(number)]),
    )
    const parse = object(shape)
    for (const states of fields.ofLength(keys.length)) {
      const prototype = Object.create(null)
      const input = Object.create(prototype)
      const output = Object.create(null)
      const invalid: Issue[] = []
      const missing: Issue[] = []
      keys.forEach((key, i) => {
        const state = states[i]
        if (state === 'present') {
          input[key] = i
          output[key] = i
        } else if (state === 'undefined') {
          input[key] = undefined
          invalid.push({ message: 'expected number', path: [key] })
        } else {
          if (state === 'hidden') Object.defineProperty(input, key, { value: i })
          if (state === 'inherited') prototype[key] = i
          if (required[i]!) missing.push({ message: 'missing key', path: [key] })
        }
      })
      const issues = [...invalid, ...missing]
      const context = keys
        .map((key, i) => `${key}${required[i]! ? '' : '?'}=${states[i]}`)
        .join(', ')
      assert.deepStrictEqual(parse(input), issues.length > 0 ? { issues } : ok(output), context)
    }
  }
})
