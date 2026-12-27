import * as fc from 'fast-check'
import { test } from 'vitest'
import type { StepOf } from '../testing/index.ts'
import { layers, nestingCases, properties, verifyNesting } from './properties.ts'

const leaf = {
  text: 'tiny',
  message: 'expected nonempty text',
  path: ['text', 1, Symbol.iterator],
  code: 'min length',
  values: [1],
} as const

function describeLayers(steps: StepOf<typeof layers>[]) {
  const names = steps.map((step) => ('value' in step ? `${step.kind}(${step.value})` : step.kind))
  return ['leaf', ...names].join(' → ')
}

for (const steps of layers.through(2)) {
  test(`preserves transforms and issues through ${describeLayers(steps)}`, () => {
    verifyNesting({ layers: steps, ...leaf })
  })
}

test('preserves transforms and issues through every triple of example layers', () => {
  for (const steps of layers.ofLength(3)) {
    try {
      verifyNesting({ layers: steps, ...leaf })
    } catch (cause) {
      throw new Error(describeLayers(steps), { cause })
    }
  }
})

for (const { kinds, arbitrary } of layers.shapesThrough(2)) {
  test(`generated inputs through ${['leaf', ...kinds].join(' → ')}`, () =>
    fc.assert(fc.property(nestingCases(arbitrary), verifyNesting), { numRuns: 20, seed: 1 }))
}

for (const property of properties)
  test(property.name, () => property.assert({ numRuns: 2_000, seed: 1 }))
