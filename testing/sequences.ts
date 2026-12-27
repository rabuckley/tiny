import * as fc from 'fast-check'
import { entries } from './entries.ts'
import { counted, product, repeat, type Search } from './search.ts'

/** A step with only a kind. */
export const unit = Symbol('unit')

export type Values<T> = { examples: readonly NoInfer<T>[]; arbitrary: fc.Arbitrary<T> }
type Definition = typeof unit | Values<unknown>
type Vocabulary<K, V> = object & { [Name in keyof K]-?: Name extends symbol ? never : V }
type Step = { kind: string; value?: unknown }

// Inline array examples infer readonly tuples, even when the arbitrary produces mutable arrays.
type PayloadOf<V> = V extends { arbitrary: fc.Arbitrary<infer T> } ? T : never
type CheckedKinds<K> = {
  [Name in keyof K]: K[Name] extends typeof unit ? typeof unit : Values<PayloadOf<K[Name]>>
}

type Names<K> = keyof K & (string | number)
type SourceNames<K> = K extends object ? `${Names<K>}` : never
type SourceValues<K> = K extends object ? PayloadOf<K[Names<K>]> : never
type StepFor<K> = K extends object
  ? {
      [Name in Names<K>]: K[Name] extends typeof unit
        ? { kind: `${Name}` }
        : { kind: `${Name}`; value: PayloadOf<K[Name]> }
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

type KindOf<S> = S extends { kind: infer Name extends string } ? Name : string

/** A fixed order of kinds, preserved when fast-check shrinks the arguments. */
export type Shape<S, Name extends string = KindOf<S>> = {
  readonly kinds: readonly Name[]
  readonly arbitrary: fc.Arbitrary<S[]>
  /** Start a fresh search over the examples at each position. */
  examples: () => Search<S[]>
}

type NamedSequences<S, Name extends string = KindOf<S>> = Sequences<S> & {
  /** Enumerate all orders of kinds, shortest first. */
  shapesThrough: (maxLength: number) => Search<Shape<S, Name>>
  /** Enumerate only orders of exactly this length. */
  shapesOfLength: (length: number) => Search<Shape<S, Name>>
  /** Replay an order independently of the search that found it. */
  shape: (kinds: readonly Name[]) => Shape<S, Name>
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

function checkedExamples<T>(examples: readonly T[], kind?: string) {
  const label = kind === undefined ? 'examples' : `examples for ${kind}`
  if (examples.length === 0) throw new RangeError(`expected at least one entry in ${label}`)
  return entries(examples, label)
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

function fixedOrder<S>(steps: fc.Arbitrary<S>[]): fc.Arbitrary<S[]> {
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

/** Keep the source names in the shape and pass the values themselves to the caller. */
export function sequencesBy<const K extends Vocabulary<K, Values<unknown>>>(
  sources: K & CheckedKinds<K>,
): NamedSequences<SourceValues<K>, SourceNames<K>>
export function sequencesBy(sources: Record<string, Values<unknown>>): NamedSequences<unknown> {
  return named(sources, (kind, values) => {
    if (values === unit) throw new TypeError(`expected values for ${kind}`)
    return { examples: [...checkedExamples(values.examples, kind)], arbitrary: values.arbitrary }
  })
}

export function sequences<const K extends Vocabulary<K, Definition>>(
  kinds: K & CheckedKinds<K>,
): NamedSequences<StepFor<K>>
export function sequences(kinds: Record<string, Definition>): NamedSequences<Step> {
  // Records can also shrink explicit examples, which have no generation context.
  const plain = { noNullPrototype: true }
  function wrap(kind: string, values: Definition): Values<Step> {
    const name = fc.constant(kind)
    if (values === unit)
      return { examples: [{ kind }], arbitrary: fc.record({ kind: name }, plain) }
    return {
      examples: Array.from(checkedExamples(values.examples, kind), (value) => ({ kind, value })),
      arbitrary: fc.record({ kind: name, value: values.arbitrary }, plain),
    }
  }
  return named(kinds, wrap, (example) => ({ ...example }))
}

function named<S>(
  kinds: Record<string, Definition>,
  prepare: (kind: string, values: Definition) => Values<S>,
  copy?: (example: S) => S,
): NamedSequences<S, string> {
  type Choice = Values<S> & { kind: string }
  const byKind = new Map<string, Choice>()
  for (const kind of Reflect.ownKeys(kinds)) {
    if (typeof kind !== 'string') throw new TypeError('expected string kind')
    byKind.set(kind, { kind, ...prepare(kind, kinds[kind]!) })
  }
  if (byKind.size === 0) throw new RangeError('expected at least one kind')
  const choices = [...byKind.values()]
  const examples = choices.flatMap((choice) => choice.examples)
  const step = fc.oneof(...choices.map((choice) => choice.arbitrary))

  function fixed(positions: Choice[]): Shape<S, string> {
    let arbitrary: fc.Arbitrary<S[]> | undefined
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

  function shapes(minLength: number, maxLength: number) {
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
