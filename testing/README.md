# Sequences

Define the steps once and check the same property three ways.

| Search               | Which steps run, in what order?                  | Where do their arguments come from? |
| -------------------- | ------------------------------------------------ | ----------------------------------- |
| `through(n)`         | Every ordering through length `n`                | Every combination of examples       |
| `shapesThrough(n)`   | Every ordering of named kinds through length `n` | fast-check, with the order fixed    |
| `arbitrary(options)` | fast-check chooses the length and steps          | fast-check                          |

## Check a law

Suppose a text editor stores a history of edits. Saving and loading that history must preserve
the order, the arguments and repeated edits.

To try it here, run `pnpm --dir testing build` from the repository root. Put the snippets
in the same TypeScript file under `testing/` so the package can resolve its own name.

```ts
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { challenge, finite, sequences, sequencesOf, type StepOf, unit } from '@rabuckley/sequences'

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
for (const steps of edits.through(2)) check(steps)

for (const { kinds, arbitrary } of edits.shapesThrough(2)) {
  console.log(kinds.join(' → ') || 'empty')
  await fc.assert(fc.property(arbitrary, check), { seed: 1, numRuns: 20 })
}

await fc.assert(fc.property(edits.arbitrary({ maxLength: 24 }), check), { seed: 1, numRuns: 2_000 })
```

`StepOf<typeof edits>` infers `{ kind: 'clear' } | { kind: 'insert', value: string }`.
Use `unit` for a step without an argument. For every other step, supply both `examples`
and an `arbitrary`.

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

Both iterators are lazy and start with the shortest cases. Budget for `1 + b + b² + … + bⁿ`
cases through length `n`. Here `b` is three concrete examples for `through` and two kinds
for `shapesThrough`. Multiply the shape count by the number of trials per shape.

Use own string keys for kinds. Numeric names become strings. If you store the vocabulary
in a separate variable, use `as const` to preserve the type of `unit`.

Supply at least one example for each argument and fill every array slot. Repeated entries
count separately. TypeScript checks examples against the arbitrary's type. An explicit example
may still fall outside its constraints or lack the context needed for shrinking. You can always
run it directly through the verifier.

## Use existing values as steps

If the system already accepts a sequence of values, `sequencesOf` gives you `through` and
`arbitrary` directly. For a two-entry cache, three keys are enough to force eviction.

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

## Which mistakes would the law catch?

```ts
const report = await challenge(verify, {
  baseline: saveAndLoad,
  variants: {
    reversed: (steps) => steps.toReversed(),
    truncated: (steps) => steps.slice(0, 2),
  },
  cases: edits.through(2),
})
assert.deepStrictEqual(report.caught[0]?.example, [
  { kind: 'clear' },
  { kind: 'insert', value: '' },
])
assert.deepStrictEqual(report.survivors, ['truncated'])
```

Reversing two different edits changes the result. Truncation survives because no case has
more than two edits. Try `through(3)` to catch it.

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

## Development

This private ESM package uses fast-check 5 as a peer. Run `pnpm check` from the repository
root to build and test both packages. Tiny's tests import `../testing/index.ts` so they run
against the current source.

See the [executable examples](examples.test.ts) for streaming UTF-8, cache eviction and undo/redo,
or [Tiny's nesting law](../test/properties.ts) and [its three searches](../test/property.test.ts)
for a parser example.
