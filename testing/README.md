# Sequences

Test a law against every short history, then let fast-check explore longer ones.
When you find a failure, keep the parts that matter fixed as you vary the rest.

- A **shape** fixes the order of the kinds. A UTF-8 decoder might fail on a lead
  byte followed by a continuation byte.
- A **pattern** fixes which values repeat. A cache might fail on `A B A C A`
  regardless of the three distinct keys you choose.

Use `sequences` for tagged operations, `sequencesBy` for named groups of existing
values, or `sequencesOf` for a single pool of values. The first two support shapes.
Use `patterns` separately when you can freely rename values.

| Search               | Which steps run, in what order?         | Where do their arguments come from? |
| -------------------- | --------------------------------------- | ----------------------------------- |
| `through(n)`         | Every ordering through length `n`       | Every combination of examples       |
| `ofLength(n)`        | Every ordering of length `n`            | Every combination of examples       |
| `shapesThrough(n)`   | Every shape through length `n`          | Examples or fast-check per shape    |
| `shapesOfLength(n)`  | Every shape of length `n`               | Examples or fast-check per shape    |
| `shape(kinds)`       | One specific order of kinds             | Examples or fast-check              |
| `arbitrary(options)` | fast-check chooses the length and steps | fast-check                          |

## Check a law

Suppose a text editor stores a history of edits. Saving and loading that history must preserve
the order, the arguments and repeated edits.

To try it here, run `pnpm --dir testing build` from the repository root. Put the snippets
in the same TypeScript file under `testing/` so the package can resolve its own name.

```ts
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import {
  challenge,
  finite,
  patternOf,
  patterns,
  sequences,
  sequencesBy,
  sequencesOf,
  type StepOf,
  unit,
} from '@rabuckley/sequences'

const edits = sequences({
  clear: unit,
  insert: { examples: ['', 'a'], arbitrary: fc.string() },
})

type Edit = StepOf<typeof edits>
type RoundTrip = (steps: Edit[]) => Edit[]
const saveAndLoad: RoundTrip = (steps) => JSON.parse(JSON.stringify(steps))

function verify(roundTrip: RoundTrip, steps: Edit[]) {
  assert.deepStrictEqual(roundTrip(structuredClone(steps)), steps)
}

const check = (steps: Edit[]) => verify(saveAndLoad, steps)
const cases = edits.through(2)
assert.equal(cases.count(), 13n)
for (const steps of cases) check(steps)

for (const { kinds, arbitrary } of edits.shapesThrough(2)) {
  console.log(kinds.join(' → ') || 'empty')
  await fc.assert(fc.property(arbitrary, check), { seed: 1, numRuns: 20 })
}

await fc.assert(fc.property(edits.arbitrary({ maxLength: 24 }), check), { seed: 1, numRuns: 2_000 })
```

`StepOf<typeof edits>` infers `{ kind: 'clear' } | { kind: 'insert', value: string }`.
Use `unit` for a step without an argument. For every other step, supply a nonempty
`examples` array with every slot filled and an `arbitrary`. Repeated entries count separately.
Use own string keys for kinds. Numeric names become strings. If you store the vocabulary
in a separate variable, use `as const` to preserve the type of `unit`.

TypeScript checks examples against the arbitrary's type. An explicit example may still fall
outside its constraints or lack the context needed for shrinking. You can always run it
directly through the verifier.

- **`through(2)`** uses the examples. Here it yields the empty sequence, three single edits
  and all nine ordered pairs, including repetitions.
- **`shapesThrough(2)`** yields seven shapes, including the empty one. For example,
  `['insert', 'insert']` gets 20 trials with two independently generated strings.
  Shrinking can simplify either string while keeping both inserts. In a test runner, use
  `kinds` to name each test. To replay a failure, rerun the same shape with its seed and path.
  If you pass explicit examples to `fc.assert`, fast-check runs them as supplied, so choose
  examples that match the shape.
- **`arbitrary({ maxLength: 24 })`** chooses a kind for each step and draws its argument
  from the corresponding arbitrary. Adding examples to `insert` leaves its probability
  unchanged. You can pass any fast-check array constraints. Shrinking can remove steps
  and simplify arguments. The result can go straight back into the verifier as a regression.

## Budget the search

Already checked the shorter histories? Run just the next length.

```ts
assert.equal(edits.ofLength(3).count(), 27n)
assert.equal(edits.shapesOfLength(3).count(), 8n)
for (const steps of edits.ofLength(3)) check(steps)
```

Each `Search<T>` is a lazy, single-use iterator. `count()` gives the total as a `bigint`
without advancing the iterator, even if you've already consumed some cases.
Lengths must be non-negative safe integers. Length zero gives one empty sequence or shape.

With `b` choices per step, budget for `bⁿ` cases at length `n` and `1 + b + b² + … + bⁿ`
through length `n`, shortest first. Here `b` is three concrete edits or two kinds.
Multiply the shape count by the number of trials per shape.

### Replay a case or split the work

The searches over examples and shapes are `IndexedSearch<T>` iterators. You can
jump to a zero-based index or take a range without visiting earlier cases.

```ts
const triples = edits.ofLength(3)
const first = triples.slice(0n, 13n)
const second = triples.slice(13n, triples.count())
assert.equal(second.count(), 14n)
assert.deepStrictEqual([...first, ...second], [...triples])
check(triples.at(13n))
```

`slice(start, end)` returns a fresh, single-use `Search<T>` with the end excluded.
Both methods take non-negative `bigint` positions relative to the whole search,
even after iteration. Reversed and out-of-bounds ranges throw. An empty slice at
the end is valid. Each length visits kinds in JavaScript own-key order and examples
in list order, with the rightmost position changing fastest. Changing the vocabulary
can change indices, so keep the concrete case for a lasting regression.

## Which mistakes would the law catch?

Use `challenge` to try the law against deliberately broken implementations.

```ts
const report = await challenge(verify, {
  baseline: saveAndLoad,
  variants: {
    reversed: (steps) => steps.toReversed(),
    truncated: (steps) => steps.slice(0, 2),
  },
  cases: edits.through(2),
})
const regression: Edit[] = [{ kind: 'clear' }, { kind: 'insert', value: '' }]
assert.deepStrictEqual(report.caught[0]?.example, regression)
assert.deepStrictEqual(report.survivors, ['truncated'])
```

Reversing two different edits changes the result. Truncation survives because no case has
more than two edits. Try `ofLength(3)` to catch it.

`challenge` consumes a finite iterable once. For each case it checks the baseline first,
then each remaining variant. They share the same case, and example values can be reused
by reference across cases. Treat inputs as immutable and build fresh state in the verifier.

- `checked` counts cases, including those checked after every variant failed.
- `caught` lists each failing variant with its first failing example and the error.
  With `through`, this is a shortest example in the supplied set.
- `survivors` names the variants that passed all supplied cases.

A verifier can assert, return a boolean or do either asynchronously. A throw, rejection or
`false` counts as a failure. Filter out inapplicable cases before calling `challenge`,
since `fc.pre(false)` throws. If the baseline fails, `challenge` rejects with an error
whose `example` and `cause` identify the case and the original failure.

## Keep a regression and vary its arguments

Keep the failing edits as a test of the fixed implementation. To check whether other
strings trigger the same bug, extract the shape or write `edits.shape(['clear', 'insert'])`.

```ts
check(regression)
const shape = edits.shape(regression.map((step) => step.kind))
assert.equal(shape.examples().count(), 2n)
for (const steps of shape.examples()) check(steps)
await fc.assert(fc.property(shape.arbitrary, check), { seed: 1 })
```

Every shape has the same interface, whether you picked it or found it with
`shapesThrough` or `shapesOfLength`. Each call to `examples()` combines the choices
at each position independently. Two inserts give four pairs, including repeats.
`shape.arbitrary` keeps the order in `shape.kinds` throughout generation and shrinking.

## Use existing values as steps

If the system already accepts a sequence of values, `sequencesOf` gives you `through`,
`ofLength` and `arbitrary` directly. For a two-entry cache, three keys are enough to force eviction.

```ts
const keys = finite('a', 'b', 'c')
const requests = sequencesOf(keys)
assert.deepStrictEqual([...requests.through(1)], [[], ['a'], ['b'], ['c']])

const operations = sequences({ put: keys, get: keys, clear: unit })
type Operation = StepOf<typeof operations>
```

`finite` takes one or more values and pairs them with `fc.constantFrom` over the same values.
Use a small pool to encourage repeated keys. To include unfamiliar keys too, supply
`{ examples: keys.examples, arbitrary: fc.oneof(keys.arbitrary, fc.string()) }` instead.

### Keep the source of each value fixed

With `sequencesBy` a shape names the source at each position. The decoder still
receives ordinary numbers. Each pair here must decode to one character.

```ts
const bytes = sequencesBy({
  lead: { examples: [0xc2, 0xdf], arbitrary: fc.integer({ min: 0xc2, max: 0xdf }) },
  continuation: { examples: [0x80, 0xbf], arbitrary: fc.integer({ min: 0x80, max: 0xbf }) },
})
const pair = bytes.shape(['lead', 'continuation'])
const decodePair = (input: number[]) =>
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(input)).length, 1)
for (const input of pair.examples()) decodePair(input)
await fc.assert(fc.property(pair.arbitrary, decodePair), { seed: 1 })
```

Sources can overlap. Save `pair.kinds` alongside a failure if you want to replay
the shape, since the values alone may belong to several sources.

## Preserve repeated values

The [cache example](examples.test.ts) finds `[0, 1, 0, 2, 0]`, the first sequence that
distinguishes LRU from FIFO. Reading `0` again makes it the most recently used key.
When `2` arrives, LRU evicts `1` and FIFO evicts `0`. The last read exposes the difference.

Number each new key in order of first appearance. For three keys, the 243 possible
histories of length five reduce to 41 patterns. This reduction is sound when renaming
keys preserves the behaviour under test. If a key like `'__proto__'` matters, test it explicitly.

```ts
const histories = patterns({ maxDistinct: 3 })
assert.equal(histories.ofLength(5).count(), 41n)
assert.deepStrictEqual(
  [...histories.ofLength(2)],
  [
    [0, 0],
    [0, 1],
  ],
)

const pattern = patternOf(['a', 'b', 'a', 'c', 'a'])
assert.deepStrictEqual(pattern.slots, [0, 1, 0, 2, 0])
assert.deepStrictEqual(pattern.fill([7, 8, 9]), [7, 8, 7, 9, 7])

const names = fc.uniqueArray(fc.string(), { minLength: pattern.width, maxLength: pattern.width })
await fc.assert(
  fc.property(names.map(pattern.fill), (input) => {
    assert.deepStrictEqual(patternOf(input).slots, pattern.slots)
  }),
  { seed: 1 },
)
```

`patterns` takes a positive safe integer cap. Its `through` and `ofLength` return
unindexed `Search<number[]>` iterators, shortest first and lexicographic within
each length. `patternOf` uses the same equality as a JavaScript `Map`. `fill`
requires exactly one distinct replacement per slot. Choose a generator that can
produce enough distinct values or fast-check may retry indefinitely.

## Development

This private ESM package uses fast-check 5 as a peer. Run `pnpm check` from the repository
root to build and test both packages. Tiny's tests import `../testing/index.ts` so they run
against the current source.

See the [executable examples](examples.test.ts) for streaming UTF-8, cache eviction and undo/redo,
or [Tiny's nesting law](../test/properties.ts) and [its three searches](../test/property.test.ts)
for a parser example.
