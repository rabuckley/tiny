import * as fc from 'fast-check'
import { test } from 'vitest'
import { layers, nestingCases, properties, verifyNesting } from './properties.ts'

const leaf = {
  text: 'tiny',
  message: 'expected nonempty text',
  path: ['text', 1, Symbol.iterator],
  code: 'min length',
  values: [1],
} as const

for (const steps of layers.through(2)) {
  const names = steps.map((step) => ('value' in step ? `${step.kind}(${step.value})` : step.kind))
  test(`preserves transforms and issues through ${['leaf', ...names].join(' → ')}`, () => {
    verifyNesting({ layers: steps, ...leaf })
  })
}

for (const { kinds, arbitrary } of layers.shapesThrough(2)) {
  test(`generated inputs through ${['leaf', ...kinds].join(' → ')}`, () =>
    fc.assert(fc.property(nestingCases(arbitrary), verifyNesting), { numRuns: 20, seed: 1 }))
}

for (const property of properties)
  test(property.name, () => property.assert({ numRuns: 2_000, seed: 1 }))
