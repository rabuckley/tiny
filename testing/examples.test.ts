import * as fc from 'fast-check'
import { expect, test } from 'vitest'
import {
  challenge,
  patternOf,
  patterns,
  sequences,
  sequencesBy,
  type StepOf,
  unit,
} from './index.ts'

test('decoding UTF-8 one byte at a time agrees with decoding the whole input', async () => {
  const bytes = sequencesBy({
    lead: { examples: [0xc2], arbitrary: fc.integer({ min: 0xc2, max: 0xdf }) },
    continuation: { examples: [0xa2], arbitrary: fc.integer({ min: 0x80, max: 0xbf }) },
    anyByte: { examples: [0], arbitrary: fc.integer({ min: 0, max: 255 }) },
  })
  function verify({ stream, flush }: { stream: boolean; flush: boolean }, input: number[]) {
    const decoder = new TextDecoder()
    let text = ''
    for (const byte of input) text += decoder.decode(Uint8Array.of(byte), { stream })
    if (flush) text += decoder.decode()
    return text === new TextDecoder().decode(Uint8Array.from(input))
  }

  const baseline = { stream: true, flush: true }
  const resetBetweenBytes = { stream: false, flush: true }
  const report = await challenge(verify, {
    baseline,
    variants: {
      missingFlush: { stream: true, flush: false },
      resetBetweenBytes,
    },
    cases: bytes.through(2),
  })
  expect(report.caught).toMatchObject([
    { variant: 'missingFlush', example: [0xc2] },
    { variant: 'resetBetweenBytes', example: [0xc2, 0xa2] },
  ])
  const split = bytes.shape(['lead', 'continuation'])
  await fc.assert(
    fc.property(
      split.arbitrary,
      (input) => verify(baseline, input) && !verify(resetBetweenBytes, input),
    ),
    { seed: 1 },
  )
  await fc.assert(
    fc.property(bytes.arbitrary(), (input) => verify(baseline, input)),
    { seed: 1 },
  )
})

test('a capacity-two LRU cache hits on either of the two most recent distinct keys', async () => {
  const requests = patterns({ maxDistinct: 3 })
  function verify(policy: 'lru' | 'fifo', keys: unknown[]) {
    const cache = new Set<unknown>()
    return keys.every((key, index) => {
      const hit = cache.has(key)
      if (policy === 'lru') cache.delete(key)
      cache.add(key)
      if (cache.size > 2) cache.delete(cache.values().next().value)

      const recent = [...new Set(keys.slice(0, index).toReversed())].slice(0, 2)
      return hit === recent.includes(key)
    })
  }
  const search = (cases: Iterable<number[]>) =>
    challenge(verify, {
      baseline: 'lru',
      variants: { fifo: 'fifo' },
      cases,
    })

  expect((await search(requests.through(4))).survivors).toEqual(['fifo'])
  const report = await search(requests.ofLength(5))
  expect(report.checked).toBe(41)
  const witness = report.caught[0]!.example
  expect(witness).toEqual([0, 1, 0, 2, 0])

  const { width, fill } = patternOf(witness)
  const names = fc.uniqueArray(fc.string(), { minLength: width, maxLength: width })
  await fc.assert(
    fc.property(names, (table) => {
      const keys = fill(table)
      return verify('lru', keys) && !verify('fifo', keys)
    }),
    { seed: 1 },
  )
})

test('undo and redo follow the current history branch after a new edit', async () => {
  const edits = sequences({
    write: { examples: ['a', 'b'], arbitrary: fc.string() },
    undo: unit,
    redo: unit,
  })
  type Edit = StepOf<typeof edits>

  function replay(clearRedo: boolean, steps: Edit[]) {
    const past = ['']
    const future: string[] = []
    for (const step of steps) {
      if (step.kind === 'write') {
        past.push(step.value)
        if (clearRedo) future.length = 0
      } else if (step.kind === 'undo' && past.length > 1) future.push(past.pop()!)
      else if (step.kind === 'redo' && future.length > 0) past.push(future.pop()!)
    }
    return past.at(-1)
  }

  function verify(clearRedo: boolean, steps: Edit[]) {
    const timeline = ['']
    let cursor = 0
    for (const step of steps) {
      if (step.kind === 'write') {
        cursor++
        timeline.splice(cursor)
        timeline.push(step.value)
      } else if (step.kind === 'undo') cursor = Math.max(0, cursor - 1)
      else cursor = Math.min(timeline.length - 1, cursor + 1)
    }
    return replay(clearRedo, steps) === timeline[cursor]
  }

  const report = await challenge(verify, {
    baseline: true,
    variants: { staleRedo: false },
    cases: edits.through(4),
  })
  expect(report.caught[0]?.example).toEqual([
    { kind: 'write', value: 'a' },
    { kind: 'undo' },
    { kind: 'write', value: 'b' },
    { kind: 'redo' },
  ])

  const branch = edits.shape(report.caught[0]!.example.map((step) => step.kind))
  expect(branch.examples().count()).toBe(4n)
  const histories = await fc.sample(branch.arbitrary, { seed: 1, numRuns: 10 })
  expect(histories.some((steps) => !verify(false, steps))).toBe(true)
  await fc.assert(
    fc.property(branch.arbitrary, (steps) => verify(true, steps)),
    { seed: 1 },
  )

  for (const { arbitrary } of edits.shapesThrough(4)) {
    // oxlint-disable-next-line no-await-in-loop -- Finish shrinking a failure before moving on.
    await fc.assert(
      fc.property(arbitrary, (steps) => verify(true, steps)),
      { seed: 1, numRuns: 5 },
    )
  }
})
