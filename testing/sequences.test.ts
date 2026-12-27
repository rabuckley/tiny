import * as fc from 'fast-check'
import { expect, expectTypeOf, test } from 'vitest'
import { finite, sequences, sequencesOf, type StepOf, unit } from './index.ts'

const layers = sequences({
  array: unit,
  field: { examples: ['x', '__proto__'], arbitrary: fc.constant<string>('generated') },
})

test('all searches infer the same steps from the arbitraries', () => {
  type Layer = { kind: 'array' } | { kind: 'field'; value: string }
  expectTypeOf<StepOf<typeof layers>>().toEqualTypeOf<Layer>()
  expectTypeOf([...layers.through(0)]).toEqualTypeOf<Layer[][]>()
  expectTypeOf(layers.arbitrary()).toEqualTypeOf<fc.Arbitrary<Layer[]>>()
  for (const shape of layers.shapesThrough(0)) {
    expectTypeOf(shape.kinds).toEqualTypeOf<readonly Layer['kind'][]>()
    expectTypeOf(shape.arbitrary).toEqualTypeOf<fc.Arbitrary<Layer[]>>()
  }

  type Choice = { left: typeof unit } | { right: typeof unit }
  type Chosen = ReturnType<typeof sequences<Choice>>
  expectTypeOf<StepOf<Chosen>>().toEqualTypeOf<{ kind: 'left' } | { kind: 'right' }>()
  // @ts-expect-error examples must be possible values of the arbitrary's type
  sequences({ field: { examples: ['y'], arbitrary: fc.constant('x') } })
})

test('sequencesOf enumerates and generates raw values', async () => {
  const numbers = sequencesOf({ examples: [1, 2], arbitrary: fc.constant<number>(3) })
  expectTypeOf<StepOf<typeof numbers>>().toEqualTypeOf<number>()
  expect([...numbers.through(2)]).toEqual([[], [1], [2], [1, 1], [1, 2], [2, 1], [2, 2]])
  const pair = numbers.arbitrary({ minLength: 2, maxLength: 2 })
  expect(await fc.sample(pair, { numRuns: 1 })).toStrictEqual([[3, 3]])
  // @ts-expect-error examples cannot widen the arbitrary's type
  sequencesOf({ examples: ['y'], arbitrary: fc.constant('x') })
})

test('finite preserves literal types and repeated choices', async () => {
  const choices = finite('x', 1, 'x')
  const raw = sequencesOf(choices)
  const named = sequences({ choose: choices })
  expectTypeOf<StepOf<typeof raw>>().toEqualTypeOf<'x' | 1>()
  expectTypeOf<StepOf<typeof named>>().toEqualTypeOf<{ kind: 'choose'; value: 'x' | 1 }>()
  expect([...raw.through(1)]).toEqual([[], ['x'], [1], ['x']])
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

test('shapesThrough visits each kind sequence once regardless of example count', async () => {
  const shapes = [...layers.shapesThrough(2)]
  expect(shapes.map((shape) => shape.kinds)).toEqual([
    [],
    ['array'],
    ['field'],
    ['array', 'array'],
    ['array', 'field'],
    ['field', 'array'],
    ['field', 'field'],
  ])
  await Promise.all(
    shapes.map(async ({ kinds, arbitrary }) => {
      const expected = kinds.map((kind) =>
        kind === 'field' ? { kind, value: 'generated' } : { kind },
      )
      expect(await fc.sample(arbitrary, { numRuns: 1, seed: 1 })).toStrictEqual([expected])
    }),
  )
})

test('generation uses the same plain step objects as enumeration', async () => {
  const pairs = layers.arbitrary({ minLength: 2, maxLength: 2 })
  const steps = (await fc.sample(pairs, { numRuns: 10, seed: 1 })).flat()
  for (const step of steps) expect(Object.getPrototypeOf(step)).toBe(Object.prototype)
})

test('through visits every ordered combination including repeats, shortest first', () => {
  const a = { kind: 'array' }
  const b = { kind: 'field', value: 'x' }
  const c = { kind: 'field', value: '__proto__' }
  expect([...layers.through(0)]).toEqual([[]])
  expect([...layers.through(2)]).toStrictEqual([
    [],
    [a],
    [b],
    [c],
    [a, a],
    [a, b],
    [a, c],
    [b, a],
    [b, b],
    [b, c],
    [c, a],
    [c, b],
    [c, c],
  ])
})

test('a large bound can be explored one sequence at a time', () => {
  const search = layers.through(Number.MAX_SAFE_INTEGER)
  expect(search.next().value).toEqual([])
  expect(search.next().value).toEqual([{ kind: 'array' }])
})

test('each named step is fresh while example values retain their identity', () => {
  const value = { id: 1 }
  const values = finite(value)
  const steps = [...sequences({ put: values }).through(2)].flat()
  expect(new Set(steps).size).toBe(3)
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
  for (const length of [-1, 0.5, Infinity]) {
    expect(() => layers.through(length).next()).toThrow(RangeError)
    expect(() => layers.shapesThrough(length).next()).toThrow(RangeError)
  }
  const empty: string[] = []
  expect(() => finite(...empty)).toThrow(RangeError)
  expect(() => sequencesOf({ examples: empty, arbitrary: fc.string() })).toThrow(RangeError)
  expect(() => sequences({})).toThrow(RangeError)
  expect(() => sequences({ field: { examples: [], arbitrary: fc.string() } })).toThrow(/field/u)
  // @ts-expect-error symbol kinds cannot be replayed as strings
  expect(() => sequences({ [Symbol('step')]: unit })).toThrow(TypeError)
})

const writes = sequences({ skip: unit, write: { examples: [42], arbitrary: fc.integer() } })

async function shrinkWrite(arbitrary: fc.Arbitrary<StepOf<typeof writes>[]>) {
  const noWrites = fc.property(arbitrary, (steps) => steps.every((step) => step.kind === 'skip'))
  let counterexample: unknown
  await fc.assert(noWrites, {
    examples: [[[{ kind: 'skip' }, { kind: 'write', value: 42 }]]],
    noDefaultPlugins: true,
    plugins: [
      () => ({
        onAllRunsComplete(result) {
          counterexample = result.counterexample
        },
      }),
    ],
  })
  return counterexample
}

test('fast-check shrinks both the sequence and the value of an explicit example', async () => {
  expect(await shrinkWrite(writes.arbitrary())).toEqual([[{ kind: 'write', value: 0 }]])
})

test('a fixed shape shrinks the value of an explicit example while keeping every step', async () => {
  const pair = [...writes.shapesThrough(2)].find(
    ({ kinds }) => kinds[0] === 'skip' && kinds[1] === 'write',
  )!
  expect(await shrinkWrite(pair.arbitrary)).toEqual([
    [{ kind: 'skip' }, { kind: 'write', value: 0 }],
  ])
})
