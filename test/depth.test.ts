import { expect, test } from 'vitest'
import {
  array,
  fail,
  literal,
  number,
  object,
  ok,
  pipe,
  string,
  tagged,
  tuple,
  union,
  unknown,
  type Parser,
} from '../src/index.ts'
import { finite, sequencesBy, sequencesOf } from '../testing/index.ts'

const nest = (depth: number, leaf: unknown) => {
  let value = leaf
  for (let i = 0; i < depth; i++) value = [value]
  return value
}

const Json: Parser = union(
  array((input) => Json(input)),
  string,
)
const Deep: Parser = array((input) => Deep(input))

const wrappers = sequencesBy({
  transform: finite((child: Parser) => pipe(child, ok)),
  alternative: finite((child: Parser) => union(number, child)),
  dispatch: finite((child: Parser) => tagged('kind', { node: child })),
})

for (const shape of wrappers.shapesThrough(2)) {
  test(`detects a cycle through ${shape.kinds.join(' → ') || 'a bare object'} and accepts the repaired chain`, () => {
    const node: Parser = object({ next: (input) => recursive(input) }, 'strip')
    const wrapped = shape
      .examples()
      .at(0n)
      .reduce((child, wrap) => wrap(child), node)
    const recursive: Parser = union(literal(null), wrapped)
    const tail: { kind: string; next: unknown } = { kind: 'node', next: null }
    let input = tail
    for (let i = 1; i < 64; i++) input = { kind: 'node', next: input }

    expect(recursive(input).issues).toBeUndefined()
    tail.next = input
    expect(recursive(input).issues).toContainEqual({
      message: 'nested too deeply',
      path: Array(64).fill('next'),
    })
    tail.next = null
    expect(recursive(input).issues).toBeUndefined()
  })
}

test('a RangeError from a recursive parser propagates and releases every container', () => {
  const error = new RangeError('out of range')
  const leaf: Parser = (input) => {
    if (input === 'throw') throw error
    return string(input)
  }
  let wrapped: Parser = array((input) => wrapped(input))
  for (let i = 0; i < 12; i++) wrapped = union(leaf, wrapped)
  const tail = ['throw']
  const input = nest(31, tail)

  expect(() => wrapped(input)).toThrow(expect.toSatisfy((cause) => cause === error))
  tail[0] = 'ok'
  expect(wrapped(input)).toEqual(ok(input))
  expect(Json(nest(500, 'ok')).issues).toBeUndefined()
})

test('long paths and later cycles cannot crowd out the first cycle at the issue limit', () => {
  const tails = sequencesOf(finite('short', 'long', 'cycle'))
  for (const tail of tails.ofLength(3)) {
    const input: unknown[] = Array(99).fill(0)
    for (const item of tail)
      input.push(item === 'cycle' ? input : item === 'long' ? nest(20, 0) : 0)

    // Only one issue still fits. Long paths already cost too much at this point.
    const cycle = tail.indexOf('cycle')
    const short = tail.indexOf('short')
    const expected = Array.from({ length: 99 }, (_, i) => ({
      message: 'expected array',
      path: [i],
    }))
    if (cycle >= 0) expected.push({ message: 'nested too deeply', path: [99 + cycle] })
    else if (short >= 0) expected.push({ message: 'expected array', path: [99 + short] })
    expect(Deep(input).issues).toStrictEqual(expected)
  }
})

test('a recursive union keeps the depth failure when earlier alternatives fill the issue budget', () => {
  const nested: Parser = union(
    number,
    array((input) => nested(input)),
  )
  const { issues } = nested(nest(600, 0))
  expect(issues?.[0]).toEqual({ message: 'expected number', path: [] })
  expect(issues).toContainEqual({ message: 'nested too deeply', path: Array(500).fill(0) })
})

test('a full container makes room for the first depth failure only', () => {
  const cyclic: unknown[] = Array(100).fill(0)
  cyclic.push(cyclic, cyclic)
  const { issues } = Deep(cyclic)
  expect(issues).toHaveLength(100)
  expect(issues?.slice(-2)).toEqual([
    { message: 'expected array', path: [98] },
    { message: 'nested too deeply', path: [100] },
  ])
})

test('a union at the depth limit leaves sibling fields independent of key order', () => {
  const Payload = object({ data: Json, meta: object({}) })
  const data = nest(499, 'ok')
  const meta = {}
  expect(Payload({ meta, data })).toEqual(ok({ meta, data }))
  expect(Payload({ data, meta })).toEqual(ok({ data, meta }))
})

test('a nested union can fall back to another container after overflowing', () => {
  const input = [nest(499, [])]
  expect(tuple(union(Deep, array(unknown)))(input)).toEqual(ok(input))
})

test('a cyclic branch can fall back without poisoning later siblings', () => {
  const cyclic: unknown[] = []
  cyclic.push([cyclic])
  expect(Deep(cyclic)).toEqual(fail('nested too deeply', [0, 0]))
  const result = tuple(union(Deep, array(unknown)), object({}))([cyclic, {}])
  expect(result.issues).toBeUndefined()
})

test('a depth failure leaves the real issues of later siblings intact', () => {
  const result = tuple(Deep, object({ name: string }))([nest(499, []), { name: 0 }])
  expect(result).toEqual({
    issues: [
      { path: Array(500).fill(0), message: 'nested too deeply' },
      { path: [1, 'name'], message: 'expected string' },
    ],
  })
})

test('every sibling can use the full remaining depth, even when inputs are shared', () => {
  for (let depth = 1; depth < 500; depth++) {
    const shared = nest(500 - depth, 'ok')
    const siblings = [shared, shared, ['shallow']]
    for (const order of [siblings, siblings.toReversed()]) {
      const input = nest(depth - 1, order)
      expect(Json(input)).toEqual(ok(input))
    }
  }
})
