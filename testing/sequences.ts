import * as fc from 'fast-check'
import { counted, product, repeat, type Search } from './search.ts'

/** A step with only a kind. */
export const unit = Symbol('unit')

export type Values<T> = { examples: readonly NoInfer<T>[]; arbitrary: fc.Arbitrary<T> }
type Kinds = { [kind: string]: typeof unit | Values<unknown>; [kind: symbol]: never }
type Step = { kind: string; value?: unknown }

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
  through: (maxLength: number) => Search<S[]>
  /** Enumerate sequences of examples of exactly this length. */
  ofLength: (length: number) => Search<S[]>
  /** Generate shrinkable sequences from the arbitraries. */
  arbitrary: (constraints?: fc.ArrayConstraints) => fc.Arbitrary<S[]>
}

/** A fixed order of kinds, preserved when fast-check shrinks the arguments. */
export type Shape<S extends { kind: string }> = {
  readonly kinds: readonly S['kind'][]
  readonly arbitrary: fc.Arbitrary<S[]>
  /** Start a fresh search over the examples at each position. */
  examples: () => Search<S[]>
}

type NamedSequences<S extends { kind: string }> = Sequences<S> & {
  /** Enumerate all orders of kinds, shortest first. */
  shapesThrough: (maxLength: number) => Search<Shape<S>>
  /** Enumerate only orders of exactly this length. */
  shapesOfLength: (length: number) => Search<Shape<S>>
  /** Replay an order independently of the search that found it. */
  shape: (kinds: readonly S['kind'][]) => Shape<S>
}
export type StepOf<T> = T extends Sequences<infer S> ? S : never

function search<S>(
  examples: readonly S[],
  step: fc.Arbitrary<S>,
  copy?: (value: S) => S,
): Sequences<S> {
  return {
    through: (maxLength) => repeat(examples, 0, maxLength, copy),
    ofLength: (length) => repeat(examples, length, length, copy),
    arbitrary: (constraints) => fc.array(step, constraints),
  }
}

function* checkedExamples<T>(examples: readonly T[], label = 'examples') {
  if (examples.length === 0) throw new RangeError(`expected at least one entry in ${label}`)
  for (let i = 0; i < examples.length; i++) {
    if (!Object.hasOwn(examples, i)) throw new TypeError(`missing entry in ${label} at index ${i}`)
    yield examples[i]!
  }
}

/** Use the same nonempty list for enumeration and generation, preserving duplicates. */
export function finite<const V extends readonly unknown[]>(...values: V): Values<V[number]> {
  if (values.length === 0) throw new RangeError('expected at least one value')
  return { examples: values, arbitrary: fc.constantFrom<V[number]>(...values) }
}

/** Enumerate and generate sequences of the values themselves. */
export function sequencesOf<T>({ examples, arbitrary }: Values<T>): Sequences<T> {
  return search([...checkedExamples(examples)], arbitrary)
}

function fixedOrder(steps: fc.Arbitrary<Step>[]): fc.Arbitrary<Step[]> {
  // Stay below the engine's argument limit. The inverse lets fast-check shrink explicit examples.
  if (steps.length <= 8192) return fc.tuple(...steps)
  const middle = Math.floor(steps.length / 2)
  return fc.tuple(fixedOrder(steps.slice(0, middle)), fixedOrder(steps.slice(middle))).map(
    ([left, right]) => left.concat(right),
    (values) => {
      if (!Array.isArray(values)) throw new TypeError('expected an array of steps')
      return [values.slice(0, middle), values.slice(middle)]
    },
  )
}

export function sequences<const K extends Kinds>(
  kinds: K & CheckedKinds<K>,
): NamedSequences<StepFor<K>>
export function sequences(kinds: Kinds): NamedSequences<Step> {
  type Choice = Values<Step> & { kind: string }
  const byKind = new Map<string, Choice>()
  // Records can also shrink explicit examples, which have no generation context.
  const plain = { noNullPrototype: true }
  for (const kind of Reflect.ownKeys(kinds)) {
    if (typeof kind !== 'string') throw new TypeError('expected string kind')
    const values = kinds[kind]!
    const name = fc.constant(kind)
    if (values === unit) {
      byKind.set(kind, { kind, examples: [{ kind }], arbitrary: fc.record({ kind: name }, plain) })
    } else {
      const examples: Step[] = []
      for (const value of checkedExamples(values.examples, `examples for ${kind}`))
        examples.push({ kind, value })
      byKind.set(kind, {
        kind,
        examples,
        arbitrary: fc.record({ kind: name, value: values.arbitrary }, plain),
      })
    }
  }
  if (byKind.size === 0) throw new RangeError('expected at least one kind')
  const choices = [...byKind.values()]
  const examples = choices.flatMap((choice) => choice.examples)
  const step = fc.oneof(...choices.map((choice) => choice.arbitrary))
  const copy = (example: Step) => ({ ...example })

  function fixed(positions: Choice[]): Shape<Step> {
    let arbitrary: fc.Arbitrary<Step[]> | undefined
    return {
      kinds: Object.freeze(positions.map((choice) => choice.kind)),
      get arbitrary() {
        arbitrary ??= fixedOrder(positions.map((choice) => choice.arbitrary))
        return arbitrary
      },
      examples: () =>
        product(
          positions.map((choice) => choice.examples),
          copy,
        ),
    }
  }

  function shapes(minLength: number, maxLength: number): Search<Shape<Step>> {
    const orders = repeat(choices, minLength, maxLength)
    function* enumerate() {
      for (const positions of orders) yield fixed(positions)
    }
    return counted(enumerate(), orders.count)
  }

  return {
    ...search(examples, step, copy),
    shapesThrough: (maxLength) => shapes(0, maxLength),
    shapesOfLength: (length) => shapes(length, length),
    shape(names) {
      if (!Array.isArray(names)) throw new TypeError('expected an array of kinds')
      const positions: Choice[] = []
      for (let i = 0; i < names.length; i++) {
        if (!Object.hasOwn(names, i)) throw new TypeError(`missing kind at index ${i}`)
        const kind: unknown = names[i]
        if (typeof kind !== 'string') throw new TypeError(`expected string kind at index ${i}`)
        const choice = byKind.get(kind)
        if (!choice) throw new RangeError(`unknown kind ${kind} at index ${i}`)
        positions.push(choice)
      }
      return fixed(positions)
    },
  }
}
