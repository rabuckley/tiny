import * as fc from 'fast-check'

/** A step with only a kind. */
export const unit = Symbol('unit')

type Values<T> = { examples: readonly NoInfer<T>[]; arbitrary: fc.Arbitrary<T> }
type Kinds = { [kind: string]: typeof unit | Values<unknown>; [kind: symbol]: never }

// Infer each payload from its arbitrary before checking the examples against it.
type CheckedKinds<K> = {
  [Name in keyof K]: K[Name] extends Values<infer T> ? Values<T> : typeof unit
}

type Names<K> = keyof K & (string | number)
type StepFor<K> = K extends Kinds
  ? {
      [Name in Names<K>]: K[Name] extends Values<infer T>
        ? { kind: `${Name}`; value: T }
        : { kind: `${Name}` }
    }[Names<K>]
  : never

type Sequences<S> = {
  /** Enumerate all sequences of the examples, starting with the empty sequence. */
  through: (maxLength: number) => Generator<S[], void>
  /** Generate shrinkable sequences from the arbitraries. */
  arbitrary: (constraints?: fc.ArrayConstraints) => fc.Arbitrary<S[]>
}
export type StepOf<T> = T extends Sequences<infer S> ? S : never

function* through<S>(examples: (() => S)[], maxLength: number): Generator<S[], void> {
  if (!Number.isSafeInteger(maxLength) || maxLength < 0)
    throw new RangeError('expected a non-negative integer length')

  const indices: number[] = []
  while (indices.length <= maxLength) {
    yield indices.map((index) => examples[index]!())

    // Count from the right. When every position rolls over, start the next length.
    let i = indices.length - 1
    while (i >= 0 && indices[i] === examples.length - 1) {
      indices[i] = 0
      i--
    }
    if (i < 0) indices.push(0)
    else indices[i] = indices[i]! + 1
  }
}

function* checkedExamples<T>(examples: readonly T[], label = 'examples') {
  if (examples.length === 0) throw new RangeError(`expected at least one entry in ${label}`)
  for (let i = 0; i < examples.length; i++) {
    if (!Object.hasOwn(examples, i)) throw new TypeError(`missing entry in ${label} at index ${i}`)
    yield examples[i]!
  }
}

export function sequences<const K extends Kinds>(kinds: K & CheckedKinds<K>): Sequences<StepFor<K>>
export function sequences(kinds: Kinds) {
  type Step = { kind: string; value?: unknown }
  const examples: (() => Step)[] = []
  const arbitraries: fc.Arbitrary<Step>[] = []
  // Records can also shrink explicit examples, which have no generation context.
  const plain = { noNullPrototype: true }
  for (const kind of Reflect.ownKeys(kinds)) {
    if (typeof kind !== 'string') throw new TypeError('expected string kind')
    const values = kinds[kind]!
    const name = fc.constant(kind)
    if (values === unit) {
      examples.push(() => ({ kind }))
      arbitraries.push(fc.record({ kind: name }, plain))
    } else {
      for (const value of checkedExamples(values.examples, `examples for ${kind}`))
        examples.push(() => ({ kind, value }))
      arbitraries.push(fc.record({ kind: name, value: values.arbitrary }, plain))
    }
  }
  if (arbitraries.length === 0) throw new RangeError('expected at least one kind')
  const step = fc.oneof(...arbitraries)
  return {
    through: (maxLength: number) => through(examples, maxLength),
    arbitrary: (constraints?: fc.ArrayConstraints) => fc.array(step, constraints),
  }
}
