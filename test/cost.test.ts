import { expect, test } from 'vitest'
import {
  array,
  literal,
  number,
  object,
  optional,
  parse,
  record,
  string,
  tagged,
  union,
  type Parser,
} from '../src/index.ts'

const BYTES = 10_000
const MILLISECONDS = 500

const List: Parser = array((input) => List(input))
const Tree: Parser = object({
  value: optional(number),
  children: array((input) => Tree(input)),
})
const Dictionary: Parser = record((input) => Dictionary(input))
const Json: Parser = union(
  string,
  array((input) => Json(input)),
  record((input) => Json(input)),
)
const Linked: Parser = tagged('t', {
  a: object({ t: literal('a'), next: (input) => Linked(input) }),
})

const list = (n: number) => Array(n).fill(0).join()
const entries = (n: number, key = '') =>
  Array.from({ length: n }, (_, i) => `"${key}${i}":0`).join()

const kinds: Record<
  string,
  { parser: Parser; open: string; close: string; leaf: (n: number) => string }
> = {
  array: { parser: List, open: '[', close: ']', leaf: list },
  object: { parser: Tree, open: '{"children":[', close: ']}', leaf: list },
  'object with unexpected keys': {
    parser: Tree,
    open: '{"children":[',
    close: ']}',
    leaf: (n) => `{${entries(n)}}`,
  },
  record: { parser: Dictionary, open: '{"k":', close: '}', leaf: (n) => `{${entries(n)}}` },
  'record with long keys': {
    parser: Dictionary,
    open: `{"${'k'.repeat(50)}":`,
    close: '}',
    leaf: (n) => `{${entries(n, 'k'.repeat(50))}}`,
  },
  union: { parser: Json, open: '[', close: ']', leaf: list },
  tagged: {
    parser: Linked,
    open: '{"t":"a","next":',
    close: '}',
    leaf: (n) => `{"t":"a",${entries(n)}}`,
  },
}

test.for(Object.keys(kinds))(
  'no input of up to 10 kB takes long to reject: %s',
  { timeout: 120_000 },
  (name) => {
    const { parser, open, close, leaf } = kinds[name]!
    const attempt = (input: unknown) => {
      const start = performance.now()
      try {
        parse(parser, input)
      } catch (error) {
        if (!(error instanceof TypeError) || !error.cause) throw error
        return performance.now() - start
      }
      throw new Error(`${name} accepted an invalid input`)
    }

    const slow: string[] = []
    for (const depth of [1, 10, 100, 300, 490, 1_000, 4_000])
      for (const issues of [1, 10, 100, 1_000]) {
        const branch = open.repeat(depth) + leaf(issues) + close.repeat(depth)
        const most = Math.floor(BYTES / (branch.length + 1))
        for (const branches of new Set([1, 4, most])) {
          if (branches < 1 || branches > most) continue
          if (branches > 1 && open.at(-1) !== '[') continue
          const text = open + Array(branches).fill(branch).join() + close
          const time = attempt(JSON.parse(text))
          if (time > MILLISECONDS)
            slow.push(
              `${Math.round(time)} ms for ${text.length} bytes: depth ${depth}, ${branches} branches, ${issues} issues in each`,
            )
        }
      }
    expect(slow).toEqual([])
  },
)

test('many deep branches side by side are rejected quickly', () => {
  const branch = '['.repeat(450) + '0,'.repeat(100) + '0' + ']'.repeat(450)
  const input = JSON.parse(`[${Array(200).fill(branch).join()}]`)
  const start = performance.now()
  expect(List(input).issues).toBeDefined()
  // Takes several seconds if the length of paths does not count towards the limit.
  expect(performance.now() - start).toBeLessThan(1_500)
})

test('keys named like the members of Object.prototype do not make a large record slow', () => {
  const ordinary = Array.from({ length: 200_000 }, (_, i) => [`k${i}`, 0] as const)
  const names = Object.getOwnPropertyNames(Object.prototype).map((name) => [name, 0] as const)
  const time = (input: unknown) => {
    const start = performance.now()
    expect(record(number)(input).issues).toBeUndefined()
    return performance.now() - start
  }
  const plain = Object.fromEntries(ordinary)
  const inherited = Object.fromEntries([...ordinary, ...names])
  time(plain)
  // Copying the output for each name would take over ten times as long.
  expect(time(inherited)).toBeLessThan(8 * time(plain))
})
