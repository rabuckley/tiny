import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  array,
  fail,
  number,
  object,
  ok,
  type Parser,
  pipe,
  string,
  tuple,
  union,
  unknown,
} from '../src/index.ts'
import { finite, patterns, sequencesOf } from '../testing/index.ts'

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
