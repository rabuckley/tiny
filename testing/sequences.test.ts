import * as fc from 'fast-check'
import { expect, expectTypeOf, test } from 'vitest'
import {
  finite,
  type IndexedSearch,
  sequences,
  sequencesBy,
  sequencesOf,
  type Shape,
  type StepOf,
  unit,
  type Values,
} from './index.ts'

const layers = sequences({
  array: unit,
  field: { examples: ['x', '__proto__'], arbitrary: fc.constant<string>('generated') },
})

test('all searches infer the same steps from the arbitraries', () => {
  type Layer = { kind: 'array' } | { kind: 'field'; value: string }
  expectTypeOf<StepOf<typeof layers>>().toEqualTypeOf<Layer>()
  expectTypeOf(layers.through(0)).toEqualTypeOf<IndexedSearch<Layer[]>>()
  expectTypeOf(layers.ofLength(0)).toEqualTypeOf<IndexedSearch<Layer[]>>()
  expectTypeOf(layers.arbitrary()).toEqualTypeOf<fc.Arbitrary<Layer[]>>()
  expectTypeOf(layers.shapesThrough(0)).toEqualTypeOf<IndexedSearch<Shape<Layer>>>()
  expectTypeOf(layers.shapesOfLength(0)).toEqualTypeOf<IndexedSearch<Shape<Layer>>>()
  const shape = layers.shape(['field'] as const)
  expectTypeOf(shape).toEqualTypeOf<Shape<Layer>>()
  expectTypeOf(shape.kinds).toEqualTypeOf<readonly Layer['kind'][]>()
  expectTypeOf(shape.arbitrary).toEqualTypeOf<fc.Arbitrary<Layer[]>>()
  expectTypeOf(shape.examples()).toEqualTypeOf<IndexedSearch<Layer[]>>()

  type Choice = { left: typeof unit } | { right: typeof unit }
  type Chosen = ReturnType<typeof sequences<Choice>>
  expectTypeOf<StepOf<Chosen>>().toEqualTypeOf<{ kind: 'left' } | { kind: 'right' }>()
  // @ts-expect-error examples must be possible values of the arbitrary's type
  sequences({ field: { examples: ['y'], arbitrary: fc.constant('x') } })
})

test('sequencesOf enumerates and generates raw values', async () => {
  const numbers = sequencesOf({ examples: [1, 2], arbitrary: fc.constant<number>(3) })
  expectTypeOf<StepOf<typeof numbers>>().toEqualTypeOf<number>()
  expectTypeOf(numbers.ofLength(2)).toEqualTypeOf<IndexedSearch<number[]>>()
  const pairs = [
    [1, 1],
    [1, 2],
    [2, 1],
    [2, 2],
  ]
  expect([...numbers.through(2)]).toEqual([[], [1], [2], ...pairs])
  expect([...numbers.ofLength(2)]).toEqual(pairs)
  const pair = numbers.arbitrary({ minLength: 2, maxLength: 2 })
  expect(await fc.sample(pair, { numRuns: 1 })).toStrictEqual([[3, 3]])
  // @ts-expect-error examples cannot widen the arbitrary's type
  sequencesOf({ examples: ['y'], arbitrary: fc.constant('x') })
})

test('sequencesBy keeps source names in shapes and returns raw values', async () => {
  const mixed = sequencesBy({
    text: { examples: ['x'], arbitrary: fc.constant<'x' | 'y'>('y') },
    1: finite(7),
  })
  type Value = 'x' | 'y' | 7
  expectTypeOf<StepOf<typeof mixed>>().toEqualTypeOf<Value>()
  expect([...mixed.through(1)]).toStrictEqual([[], [7], ['x']])
  const pair = mixed.shape(['text', '1'])
  expectTypeOf(pair).toEqualTypeOf<Shape<Value, 'text' | '1'>>()
  expect([...pair.examples()]).toStrictEqual([['x', 7]])
  expect(await fc.sample(pair.arbitrary, { numRuns: 1 })).toStrictEqual([['y', 7]])
  // @ts-expect-error examples must match their own source's arbitrary
  sequencesBy({ text: { examples: [7], arbitrary: fc.string() }, number: finite(7) })
})

test('inline examples can contain mutable arrays', () => {
  const arbitrary = fc.array(fc.integer())
  const chunks = sequencesBy({ data: { examples: [[1]], arbitrary } })
  const packets = sequences({ write: { examples: [[1]], arbitrary }, close: unit })
  expectTypeOf<StepOf<typeof chunks>>().toEqualTypeOf<number[]>()
  expectTypeOf<StepOf<typeof packets>>().toEqualTypeOf<
    { kind: 'write'; value: number[] } | { kind: 'close' }
  >()
  expect([...chunks.ofLength(1)]).toEqual([[[1]]])
})

test('a vocabulary declared with an interface retains its names and values', () => {
  interface Sources {
    text: Values<string>
  }
  const sources: Sources = { text: finite('x') }
  const raw = sequencesBy(sources)
  const tagged = sequences(sources)
  expectTypeOf(raw.shape(['text'])).toEqualTypeOf<Shape<string, 'text'>>()
  expectTypeOf<StepOf<typeof tagged>>().toEqualTypeOf<{ kind: 'text'; value: string }>()
})

test('overlapping sources preserve each choice and the identity of its value', async () => {
  const value = { kind: 'payload' }
  const choices = sequencesBy({ left: finite(value), right: finite(value) })
  expect([...choices.shapesOfLength(1)].map((shape) => shape.kinds)).toEqual([['left'], ['right']])
  const singles = [...choices.ofLength(1)]
  expect(singles).toHaveLength(2)
  for (const [step] of singles) expect(step).toBe(value)
  expect(choices.shape(['right']).examples().at(0n)[0]).toBe(value)
  const single = choices.arbitrary({ minLength: 1, maxLength: 1 })
  const [generated] = await fc.sample(single, { numRuns: 1 })
  expect(generated![0]).toBe(value)
  // @ts-expect-error shapes use source names even when the values have a kind
  expect(() => choices.shape(['payload'])).toThrow(/payload/u)
})

test('sequencesBy rejects missing values and invalid source names', () => {
  expect(() => sequencesBy({})).toThrow(RangeError)
  expect(() => sequencesBy({ empty: { examples: [], arbitrary: fc.string() } })).toThrow(/empty/u)
  const invalid = { examples: new Set(['x']), arbitrary: fc.string() }
  // @ts-expect-error a non-array must not silently remove one source from the search
  expect(() => sequencesBy({ good: finite(1), bad: invalid })).toThrow(/bad/u)
  // @ts-expect-error a source must provide values
  expect(() => sequencesBy({ skip: unit })).toThrow(TypeError)
  // @ts-expect-error symbol names cannot be replayed as strings
  expect(() => sequencesBy({ [Symbol('source')]: finite(1) })).toThrow(TypeError)
  const numbers = sequencesBy({ 1: finite(7) })
  // @ts-expect-error numeric keys are replayed as strings
  expect(() => numbers.shape([1])).toThrow(TypeError)
})

test('finite preserves literal types and repeated choices', async () => {
  const choices = finite('x', 1, 'x')
  expectTypeOf(choices).toEqualTypeOf<Values<'x' | 1>>()
  const raw = sequencesOf(choices)
  const named = sequences({ choose: choices })
  expectTypeOf<StepOf<typeof raw>>().toEqualTypeOf<'x' | 1>()
  expectTypeOf<StepOf<typeof named>>().toEqualTypeOf<{ kind: 'choose'; value: 'x' | 1 }>()
  const search = raw.through(1)
  expect(search.count()).toBe(4n)
  expect(search.next().value).toEqual([])
  expect(search.count()).toBe(4n)
  expect([...search]).toEqual([['x'], [1], ['x']])
  expect(search.count()).toBe(4n)
  const params = { seed: 1, numRuns: 20 }
  expect(await fc.sample(choices.arbitrary, params)).toEqual(
    await fc.sample(fc.constantFrom('x', 1, 'x'), params),
  )
})

test('numeric kinds become strings in all searches', async () => {
  const single = sequences({ 1: finite('x') })
  expectTypeOf<StepOf<typeof single>>().toEqualTypeOf<{ kind: '1'; value: 'x' }>()
  const step = { kind: '1', value: 'x' }
  expect([...single.through(1)]).toEqual([[], [step]])
  expect([...single.shapesThrough(1)].map((shape) => shape.kinds)).toEqual([[], ['1']])
  const pair = single.arbitrary({ minLength: 2, maxLength: 2 })
  expect(await fc.sample(pair, { numRuns: 1, seed: 1 })).toStrictEqual([[step, step]])
})

test('shape searches visit each kind sequence once regardless of example count', async () => {
  const shapes = [...layers.shapesThrough(2)]
  const pairs = [
    ['array', 'array'],
    ['array', 'field'],
    ['field', 'array'],
    ['field', 'field'],
  ]
  expect(shapes.map((shape) => shape.kinds)).toEqual([[], ['array'], ['field'], ...pairs])
  expect([...layers.shapesOfLength(2)].map((shape) => shape.kinds)).toEqual(pairs)
  await Promise.all(
    shapes.map(async ({ kinds, arbitrary }) => {
      const expected = kinds.map((kind) =>
        kind === 'field' ? { kind, value: 'generated' } : { kind },
      )
      expect(await fc.sample(arbitrary, { numRuns: 1, seed: 1 })).toStrictEqual([expected])
    }),
  )
})

test('length zero gives one empty sequence and one shape with that example', () => {
  expect([...layers.ofLength(0)]).toEqual([[]])
  const shapes = [...layers.shapesOfLength(0)]
  expect(shapes.map((shape) => shape.kinds)).toEqual([[]])
  for (const shape of [shapes[0]!, layers.shape([])]) {
    expect(shape.examples().count()).toBe(1n)
    expect([...shape.examples()]).toEqual([[]])
  }
})

test('a shape snapshots its kinds and combines examples independently at each position', async () => {
  const kinds: StepOf<typeof layers>['kind'][] = ['field', 'array', 'field']
  const shape = layers.shape(kinds)
  kinds.length = 0
  const a = { kind: 'array' }
  const x = { kind: 'field', value: 'x' }
  const y = { kind: 'field', value: '__proto__' }
  const generated = { kind: 'field', value: 'generated' }
  expect(shape.kinds).toEqual(['field', 'array', 'field'])
  expect(shape.examples().count()).toBe(4n)
  expect([...shape.examples()]).toStrictEqual([
    [x, a, x],
    [x, a, y],
    [y, a, x],
    [y, a, y],
  ])
  expect(await fc.sample(shape.arbitrary, { numRuns: 1 })).toStrictEqual([
    [generated, a, generated],
  ])
})

test('shape accepts only declared kinds at every position', () => {
  // @ts-expect-error unknown kinds cannot be replayed
  expect(() => layers.shape(['field', 'missing'])).toThrow(/missing/u)
  // @ts-expect-error inherited names are not declared kinds
  expect(() => layers.shape(['constructor'])).toThrow(/constructor/u)
  expect(() => layers.shape(new Array<'field'>(1))).toThrow(TypeError)
  const special = sequences({ ['__proto__']: unit, constructor: unit })
  expect([...special.shape(['__proto__', 'constructor']).examples()]).toStrictEqual([
    [{ kind: '__proto__' }, { kind: 'constructor' }],
  ])
})

test('generation uses the same plain step objects as enumeration', async () => {
  const pairs = layers.arbitrary({ minLength: 2, maxLength: 2 })
  const steps = (await fc.sample(pairs, { numRuns: 10, seed: 1 })).flat()
  for (const step of steps) expect(Object.getPrototypeOf(step)).toBe(Object.prototype)
})

test('example searches visit every ordered combination including repeats, shortest first', () => {
  const a = { kind: 'array' }
  const b = { kind: 'field', value: 'x' }
  const c = { kind: 'field', value: '__proto__' }
  expect([...layers.through(0)]).toEqual([[]])
  const pairs = [
    [a, a],
    [a, b],
    [a, c],
    [b, a],
    [b, b],
    [b, c],
    [c, a],
    [c, b],
    [c, c],
  ]
  expect([...layers.through(2)]).toStrictEqual([[], [a], [b], [c], ...pairs])
  expect([...layers.ofLength(2)]).toStrictEqual(pairs)
})

test('counts stay exact beyond safe integers without enumerating the search', () => {
  expect(layers.ofLength(40).count()).toBe(3n ** 40n)
  expect(layers.through(40).count()).toBe((3n ** 41n - 1n) / 2n)
  expect(layers.shapesOfLength(60).count()).toBe(2n ** 60n)
  expect(layers.shapesThrough(60).count()).toBe(2n ** 61n - 1n)
  const moves = sequences({ move: finite(-1, 0, 1) })
  const search = moves.shape(new Array<'move'>(40).fill('move')).examples()
  expect(search.count()).toBe(3n ** 40n)
  expect(search.next().value).toHaveLength(40)
})

test('a single long order can be counted and generated', async () => {
  const moves = sequences({ left: unit })
  const [shape] = moves.shapesOfLength(150_000)
  expect(shape!.kinds).toHaveLength(150_000)
  expect(shape!.examples().count()).toBe(1n)
  const [steps] = await fc.sample(shape!.arbitrary, { numRuns: 1, seed: 1 })
  expect(steps).toHaveLength(150_000)
})

test('one choice gives one case per length even at the largest safe bound', () => {
  const single = sequencesOf(finite(1))
  expect(single.ofLength(Number.MAX_SAFE_INTEGER).count()).toBe(1n)
  expect(single.through(Number.MAX_SAFE_INTEGER).count()).toBe(2n ** 53n)
})

test('a large bound can be explored one sequence at a time', () => {
  const search = layers.through(Number.MAX_SAFE_INTEGER)
  expect(search.next().value).toEqual([])
  expect(search.next().value).toEqual([{ kind: 'array' }])
})

test('each named step is fresh while example values retain their identity', () => {
  const value = { id: 1 }
  const values = finite(value, value)
  const named = sequences({ put: values })
  const shape = named.shape(['put', 'put'])
  const first = [...shape.examples()]
  const second = [...shape.examples()]
  expect(first).toHaveLength(4)
  expect(second).toStrictEqual(first)
  const steps = [...named.through(2), ...first, ...second].flat()
  expect(new Set(steps).size).toBe(steps.length)
  for (const step of steps) expect(step.value).toBe(value)
  expect([...sequencesOf(values).through(1)].flat()[0]).toBe(value)
})

test('a missing example is different from an explicit undefined', () => {
  const sparse = { examples: new Array<number>(1), arbitrary: fc.integer() }
  expect(() => sequencesOf(sparse)).toThrow(/example/u)
  expect(() => sequences({ write: sparse })).toThrow(/write/u)
  expect([...sequencesOf(finite(undefined)).through(1)]).toStrictEqual([[], [undefined]])
})

test('invalid bounds and omitted cases cannot silently skip coverage', () => {
  for (const length of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => layers.through(length).next()).toThrow(RangeError)
    expect(() => layers.ofLength(length).count()).toThrow(RangeError)
    expect(() => layers.shapesThrough(length).next()).toThrow(RangeError)
    expect(() => layers.shapesOfLength(length).count()).toThrow(RangeError)
  }
  const empty: string[] = []
  expect(() => finite(...empty)).toThrow(RangeError)
  expect(() => sequencesOf({ examples: empty, arbitrary: fc.string() })).toThrow(RangeError)
  expect(() => sequences({})).toThrow(RangeError)
  expect(() => sequences({ field: { examples: [], arbitrary: fc.string() } })).toThrow(/field/u)
  // @ts-expect-error symbol kinds cannot be replayed as strings
  expect(() => sequences({ [Symbol('step')]: unit })).toThrow(TypeError)
})

async function shrinkExample<T>(property: fc.Property<[T]>, example: T) {
  let counterexample: T | undefined
  await fc.assert(property, {
    examples: [[example]],
    noDefaultPlugins: true,
    plugins: [
      () => ({
        onAllRunsComplete(result) {
          counterexample = result.counterexample?.[0]
        },
      }),
    ],
  })
  return counterexample
}

const writes = sequences({ skip: unit, write: { examples: [42], arbitrary: fc.integer() } })

function shrinkWrite(arbitrary: fc.Arbitrary<StepOf<typeof writes>[]>) {
  const noWrites = fc.property(arbitrary, (steps) => steps.every((step) => step.kind === 'skip'))
  return shrinkExample(noWrites, [{ kind: 'skip' }, { kind: 'write', value: 42 }])
}

test('fast-check shrinks both the sequence and the value of an explicit example', async () => {
  expect(await shrinkWrite(writes.arbitrary())).toEqual([{ kind: 'write', value: 0 }])
})

test('a fixed shape shrinks the value of an explicit example while keeping every step', async () => {
  const pair = writes.shape(['skip', 'write'])
  expect(await shrinkWrite(pair.arbitrary)).toEqual([{ kind: 'skip' }, { kind: 'write', value: 0 }])
})

test('a sequencesBy shape shrinks equal values according to their respective sources', async () => {
  const numbers = sequencesBy({
    higher: { examples: [42], arbitrary: fc.integer({ min: 20, max: 50 }) },
    lower: { examples: [42], arbitrary: fc.integer({ min: 10, max: 50 }) },
  })
  const pair = numbers.shape(['lower', 'higher'])
  const fails = fc.property(pair.arbitrary, () => false)
  expect(await shrinkExample(fails, [42, 42])).toEqual([10, 20])
})
