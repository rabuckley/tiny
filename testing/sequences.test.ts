import * as fc from 'fast-check'
import { expect, expectTypeOf, test } from 'vitest'
import { sequences, type StepOf, unit } from './index.ts'

const layers = sequences({
  array: unit,
  field: { examples: ['x', '__proto__'], arbitrary: fc.string() },
})

test('both searches infer the same steps from the arbitraries', () => {
  type Layer = { kind: 'array' } | { kind: 'field'; value: string }
  expectTypeOf<StepOf<typeof layers>>().toEqualTypeOf<Layer>()
  expectTypeOf([...layers.through(0)]).toEqualTypeOf<Layer[][]>()
  expectTypeOf(layers.arbitrary()).toEqualTypeOf<fc.Arbitrary<Layer[]>>()

  type Choice = { left: typeof unit } | { right: typeof unit }
  type Chosen = ReturnType<typeof sequences<Choice>>
  expectTypeOf<StepOf<Chosen>>().toEqualTypeOf<{ kind: 'left' } | { kind: 'right' }>()
  // @ts-expect-error examples must be possible values of the arbitrary's type
  sequences({ field: { examples: ['y'], arbitrary: fc.constant('x') } })
})

test('numeric kinds become strings in both searches', async () => {
  const single = sequences({ 1: { examples: ['x'], arbitrary: fc.constant('x') } })
  expectTypeOf<StepOf<typeof single>>().toEqualTypeOf<{ kind: '1'; value: 'x' }>()
  const step = { kind: '1', value: 'x' }
  expect([...single.through(1)]).toEqual([[], [step]])
  const pair = single.arbitrary({ minLength: 2, maxLength: 2 })
  expect(await fc.sample(pair, { numRuns: 1, seed: 1 })).toStrictEqual([[step, step]])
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

test('sparse example arrays cannot introduce undefined values', () => {
  const sparse = { examples: new Array<number>(1), arbitrary: fc.integer() }
  expect(() => sequences({ write: sparse })).toThrow(/write/u)
})

test('invalid bounds and omitted cases cannot silently skip coverage', () => {
  for (const length of [-1, 0.5, Infinity])
    expect(() => layers.through(length).next()).toThrow(RangeError)
  expect(() => sequences({})).toThrow(RangeError)
  expect(() => sequences({ field: { examples: [], arbitrary: fc.string() } })).toThrow(/field/u)
  // @ts-expect-error symbol kinds cannot be replayed as strings
  expect(() => sequences({ [Symbol('step')]: unit })).toThrow(TypeError)
})

test('fast-check shrinks both the sequence and the value of an explicit example', async () => {
  const writes = sequences({ skip: unit, write: { examples: [42], arbitrary: fc.integer() } })
  const noWrites = fc.property(writes.arbitrary(), (steps) =>
    steps.every((step) => step.kind === 'skip'),
  )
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
  expect(counterexample).toEqual([[{ kind: 'write', value: 0 }]])
})
