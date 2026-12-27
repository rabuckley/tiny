import * as fc from 'fast-check'
import assert from 'node:assert/strict'
import * as v from 'valibot'
import { z } from 'zod'
import {
  array,
  boolean,
  check,
  type Issue,
  literal,
  number,
  object,
  ok,
  optional,
  type Parser,
  pipe,
  record,
  string,
  tagged,
  tuple,
  union,
} from '../src/index.ts'
import { sequences, type StepOf, unit } from '../testing/index.ts'

const property = <T>(name: string, arbitrary: fc.Arbitrary<T>, verify: (value: T) => void) => ({
  name,
  assert: (parameters: fc.Parameters<[T]>) => fc.assert(fc.property(arbitrary, verify), parameters),
})

const key = fc.oneof(fc.string(), fc.constantFrom(...Object.getOwnPropertyNames(Object.prototype)))
const primitive = fc.oneof(
  fc.string(),
  fc.double(),
  fc.bigInt(),
  fc.constantFrom(0, -0, NaN, Infinity, -Infinity, '', true, false, null, undefined, Symbol('s')),
)

const literals = property(
  'literal matches set membership and lists every choice in declaration order',
  fc.record({ choices: fc.array(primitive), candidate: primitive }),
  ({ choices, candidate }) => {
    const parser = literal(...choices)
    const members = new Set<unknown>(choices)
    const values = choices.map(String)
    const issue =
      values.length > 0
        ? { message: `expected ${values.join(' | ')}`, path: [], code: 'expected one of', values }
        : { message: 'no alternatives', path: [] }
    for (const input of [...choices, candidate, -0, 0, NaN, Symbol('s')]) {
      const result = parser(input)
      if (members.has(input)) assert.deepStrictEqual(result, { value: input, issues: undefined })
      else assert.deepStrictEqual(result, { issues: [issue] })
    }
  },
)

const keyed = { examples: ['x', '__proto__'], arbitrary: key }
export const layers = sequences({
  array: unit,
  tuple: unit,
  union: unit,
  transform: unit,
  field: keyed,
  entry: keyed,
  tag: keyed,
})

type Layer = StepOf<typeof layers>
type Nesting = Required<Issue> & { layers: readonly Layer[]; text: string }

export function nestingCases(steps: fc.Arbitrary<Layer[]>) {
  return fc.record({
    layers: steps,
    text: fc.string({ minLength: 1 }),
    message: fc.string(),
    path: fc.array(fc.oneof(key, fc.integer(), fc.constant(Symbol.iterator)), { maxLength: 4 }),
    code: fc.string(),
    values: fc.array(primitive),
  })
}

const nesting = property(
  'nested transforms reach the output and failures keep their paths and metadata',
  nestingCases(layers.arbitrary({ maxLength: 24, size: 'medium' })),
  verifyNesting,
)

export function verifyNesting({ layers: steps, text, message, path, code, values }: Nesting) {
  let parser: Parser = check(
    pipe(string, (value) => ok(value.length)),
    (length) => length > 0,
    message,
    Object.freeze(path),
    { code, values: Object.freeze(values) },
  )
  let valid: unknown = text
  let invalid: unknown = ''
  let expected: unknown = text.length
  let issues: Issue[] = [{ message, path, code, values }]

  // Both inputs must reach the leaf, even when it is buried under many containers.
  function wrap(segment: PropertyKey, input: (child: unknown) => object, output = input) {
    valid = Object.freeze(input(valid))
    invalid = Object.freeze(input(invalid))
    expected = output(expected)
    issues = issues.map((issue) => ({ ...issue, path: [segment, ...issue.path] }))
  }

  for (const step of steps) {
    switch (step.kind) {
      case 'array':
        parser = array(parser)
        wrap(0, (child) => [child])
        break
      case 'tuple':
        parser = tuple(boolean, parser, number)
        wrap(1, (child) => [true, child, 0])
        break
      case 'transform':
        parser = pipe(parser, (value) => ok([value]))
        expected = [expected]
        break
      case 'union':
        parser = union(boolean, parser)
        issues.unshift({ message: 'expected boolean', path: [] })
        break
      case 'field': {
        const field = step.value
        parser = object({ [field]: optional(parser) }, 'strip')
        const prototype = field in Object.prototype ? null : Object.prototype
        wrap(
          field,
          (child) => ({ [field]: child, [field + '!']: 'extra' }),
          (child) => ({ __proto__: prototype, [field]: child }),
        )
        break
      }
      case 'entry': {
        const field = step.value
        parser = record(parser)
        wrap(
          field,
          (child) => ({ [field]: child }),
          (child) => ({ __proto__: null, [field]: child }),
        )
        break
      }
      case 'tag':
        parser = tagged('kind', { [step.value]: object({ value: parser }, 'strip') })
        wrap(
          'value',
          (value) => ({ kind: step.value, value }),
          (value) => ({ value }),
        )
        break
    }
  }

  // Reusing the parser after a success must give the same failure.
  assert.deepStrictEqual(parser(invalid), { issues })
  assert.deepStrictEqual(parser(valid), { value: expected, issues: undefined })
  assert.deepStrictEqual(parser(invalid), { issues })
}

type Tree = { id: number; children: Tree[] }
const tree: Parser<Tree> = object({ id: number, children: array((input) => tree(input)) })
const forest = array(tree)

const recursion = property(
  'recursive parsers copy shared branches but reject every path back to an ancestor',
  fc.record({ parents: fc.array(fc.nat(), { maxLength: 40, size: 'medium' }), back: fc.nat() }),
  ({ parents, back }) => {
    const root: Tree = { id: 0, children: [] }
    const nodes = [{ node: root, path: [] as PropertyKey[], ancestors: [root] }]
    // A parent always precedes its children, even after fast-check shrinks the list.
    for (const index of parents) {
      const { node, path, ancestors } = nodes[index % nodes.length]!
      const child: Tree = { id: nodes.length, children: [] }
      nodes.push({
        node: child,
        path: [...path, 'children', node.children.length],
        ancestors: [...ancestors, child],
      })
      node.children.push(child)
    }
    const input = [root, root]
    const expected = structuredClone(input)
    const seen = new Set<object>([input, ...nodes.flatMap(({ node }) => [node, node.children])])
    const fresh = (value: unknown) => {
      if (typeof value !== 'object' || !value) return
      assert.ok(!seen.has(value), 'shared output container')
      seen.add(value)
      for (const child of Object.values(value)) fresh(child)
    }
    for (let i = 0; i < 2; i++) {
      const result = forest(input)
      assert.deepStrictEqual(result, { value: expected, issues: undefined })
      assert.deepStrictEqual(input, expected)
      fresh(result.value)
    }
    const { node, path, ancestors } = nodes.at(-1)!
    node.children.push(ancestors[back % ancestors.length]!, { id: NaN, children: [] })
    const issues = [0, 1].flatMap((index) => [
      { message: 'nested too deeply', path: [index, ...path, 'children', 0] },
      { message: 'expected number', path: [index, ...path, 'children', 1, 'id'] },
    ])
    assert.deepStrictEqual(forest(input), { issues })
  },
)

const roles = ['admin', 'member'] as const
const users = array(
  object(
    {
      name: string,
      role: literal(...roles),
      location: optional(tuple(number, number)),
    },
    'strip',
  ),
)
const zodUsers = z.array(
  z.object({
    name: z.string(),
    role: z.enum(roles),
    location: z.exactOptional(z.tuple([z.number(), z.number()])),
  }),
)
const coordinate = v.pipe(v.number(), v.finite())
const valibotUsers = v.array(
  v.object({
    name: v.string(),
    role: v.picklist(roles),
    location: v.exactOptional(v.strictTuple([coordinate, coordinate])),
  }),
)
const finite = fc.double({ noNaN: true, noDefaultInfinity: true })
const user = fc.record(
  {
    name: fc.string(),
    role: fc.constantFrom(...roles),
    location: fc.tuple(finite, finite),
    extra: primitive,
  },
  { requiredKeys: ['name', 'role'] },
)

const comparison = property(
  'nested user lists agree with Zod and Valibot before and after corruption',
  fc.record({
    list: fc.array(user, { minLength: 1 }),
    index: fc.nat(),
    fault: fc.constantFrom(
      { name: null },
      { role: 'guest' },
      { location: undefined },
      { location: [1] },
      { location: [0, 1, 2] },
      { location: [0, Infinity] },
    ),
  }),
  ({ list, index, fault }) => {
    const result = users(list)
    assert.deepStrictEqual(result, { value: zodUsers.parse(list), issues: undefined })
    assert.deepStrictEqual(result.value, v.parse(valibotUsers, list))
    const at = index % list.length
    const invalid = list.map((item, i) => (i === at ? { ...item, ...fault } : item))
    const zod = zodUsers.safeParse(invalid)
    assert.equal(zod.success, false)
    assert.equal(v.safeParse(valibotUsers, invalid).success, false)
    assert.deepStrictEqual(
      users(invalid).issues?.map((issue) => issue.path),
      zod.error.issues.map((issue) => issue.path),
    )
  },
)

export const properties = [literals, nesting, recursion, comparison]
