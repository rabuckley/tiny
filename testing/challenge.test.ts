import { expect, expectTypeOf, test } from 'vitest'
import { challenge, sequences, type StepOf, unit } from './index.ts'

test('each variant gets its first distinguishing example from a single pass', async () => {
  const moves = sequences({ left: unit, right: unit })
  const copy = (path: string[]) => [...path]
  const report = await challenge(
    (roundTrip, steps) => {
      const path = steps.map((step) => step.kind)
      expect(roundTrip(path)).toEqual(path)
    },
    {
      cases: moves.through(2),
      baseline: copy,
      variants: {
        reverse: (path) => path.toReversed(),
        deduplicate: (path) => [...new Set(path)],
        truncate: (path) => path.slice(0, 2),
      },
    },
  )
  expectTypeOf(report.caught[0]?.example).toEqualTypeOf<StepOf<typeof moves>[] | undefined>()

  const left = { kind: 'left' }
  const right = { kind: 'right' }
  expect(report).toEqual({
    checked: 7,
    caught: [
      { variant: 'deduplicate', example: [left, left], error: expect.any(Error) },
      { variant: 'reverse', example: [left, right], error: expect.any(Error) },
    ],
    survivors: ['truncate'],
  })
})

test('each case runs the baseline first and skips variants that already returned false', async () => {
  const calls: string[] = []
  const report = await challenge(
    (subject, input) => {
      calls.push(`${subject}:${input}`)
      return Promise.resolve(subject === 'baseline')
    },
    { baseline: 'baseline', variants: { first: 'first', second: 'second' }, cases: [1, 2] },
  )
  expect(calls).toEqual(['baseline:1', 'first:1', 'second:1', 'baseline:2'])
  expect(report.caught).toEqual([
    { variant: 'first', example: 1, error: expect.any(Error) },
    { variant: 'second', example: 1, error: expect.any(Error) },
  ])
})

test('a later baseline failure invalidates earlier witnesses', async () => {
  const cause = new Error('bad fixture')
  const run = challenge(
    (subject, input) => {
      if (input === 2) throw cause
      return subject === 'good'
    },
    { baseline: 'good', variants: { broken: 'bad' }, cases: [1, 2] },
  )
  await expect(run).rejects.toMatchObject({ example: 2, cause })
})

test('awaits rejections and preserves the original error', async () => {
  const error = new Error('offline')
  const report = await challenge((online) => (online ? Promise.resolve() : Promise.reject(error)), {
    baseline: true,
    variants: { offline: false },
    cases: [1, 2],
  })
  expect(report.caught[0]?.error).toBe(error)
})

test('empty cases and empty variants cannot pass by accident', async () => {
  const baseline = 1
  const verify = () => true
  await expect(challenge(verify, { baseline, variants: { twice: 2 }, cases: [] })).rejects.toThrow(
    RangeError,
  )
  await expect(challenge(verify, { baseline, variants: {}, cases: [1] })).rejects.toThrow(
    RangeError,
  )
})
