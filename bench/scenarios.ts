import { project, samples } from './fixtures/samples.ts'

type Issue = { readonly message: string; readonly path?: ArrayLike<unknown> | undefined }

export type Validate = (input: unknown) => unknown

export type Schemas = {
  readonly flat: () => Validate
  readonly nestedStrict: () => Validate
  readonly nestedStrip: () => Validate
  readonly medium: () => Validate
  readonly array: () => Validate
  readonly unionTagged: () => Validate
  readonly unionPlain: () => Validate
  readonly deep: () => Validate
}

export type Adapter = {
  readonly schemas: Schemas
  /** Each `salt` must give a different schema. */
  readonly construct: (salt: number) => unknown
  readonly read: (
    result: unknown,
  ) => { readonly value: unknown } | { readonly issues: readonly Issue[] }
}

export type Scenario = {
  readonly description: string
  readonly schema: keyof Schemas
  readonly inputs: readonly unknown[]
  readonly expect: { readonly value: (input: unknown) => unknown } | { readonly issues: number }
  readonly rejects: readonly unknown[]
}

const POOL = 64

// Through JSON, to give the objects the hidden classes that `JSON.parse` would.
const pool = (make: (i: number) => unknown, size = POOL): unknown[] =>
  Array.from({ length: size }, (_, i) => JSON.parse(JSON.stringify(make(i))) as unknown)

const same = { value: (input: unknown) => input }

const flat = (i: number) => ({
  id: i,
  name: `User ${i}`,
  email: `user.${i}@example.com`,
  active: i % 2 === 0,
  score: i * 1.5,
  country: ['GB', 'FR', 'US'][i % 3],
  city: `City ${i % 9}`,
  zip: String(10_000 + i),
  role: i % 5 ? 'member' : 'admin',
  age: 18 + i,
})

// The object used by https://github.com/moltar/typescript-runtime-type-benchmarks.
const nested = (i: number) => ({
  number: i,
  negNumber: -i - 1,
  maxNumber: Number.MAX_VALUE,
  string: `string ${i}`,
  longString: `${i} Lorem ipsum dolor sit amet, consectetur adipiscing elit. `.repeat(8),
  boolean: i % 2 === 0,
  deeplyNested: { foo: `bar ${i}`, num: i, bool: i % 3 === 0 },
})

const nestedWithUnknown = (i: number) => {
  const value = nested(i)
  return {
    ...value,
    extra: i,
    [`extra${i % 4}`]: 'x',
    deeplyNested: { ...value.deeplyNested, extra: [i] },
  }
}

const row = (i: number) => ({ id: i, name: `Row ${i}`, active: i % 2 === 0 })

export const scenarios: Record<string, Scenario> = {
  flat: {
    description: 'strict object, 10 primitive keys',
    schema: 'flat',
    inputs: pool(flat),
    expect: same,
    rejects: [
      { ...flat(1), extra: 1 },
      { ...flat(1), age: 'x' },
      { ...flat(1), role: 'owner' },
      {},
      [],
    ],
  },
  'nested-strict': {
    description: 'moltar benchmark object, unknown keys rejected',
    schema: 'nestedStrict',
    inputs: pool(nested),
    expect: same,
    rejects: [
      nestedWithUnknown(1),
      { ...nested(1), deeplyNested: { ...nested(1).deeplyNested, extra: 1 } },
      { ...nested(1), number: NaN },
      { ...nested(1), number: Infinity },
    ],
  },
  'nested-strip': {
    description: 'moltar benchmark object, unknown keys present and stripped',
    schema: 'nestedStrip',
    inputs: pool(nestedWithUnknown),
    expect: {
      value: (input) => {
        const { number, negNumber, maxNumber, string, longString, boolean, deeplyNested } =
          input as ReturnType<typeof nestedWithUnknown>
        const { foo, num, bool } = deeplyNested
        return {
          number,
          negNumber,
          maxNumber,
          string,
          longString,
          boolean,
          deeplyNested: { foo, num, bool },
        }
      },
    },
    rejects: [
      { ...nested(1), string: 1 },
      { ...nested(1), deeplyNested: {} },
    ],
  },
  medium: {
    description: 'realistic API payload, the schema that `pnpm size` measures',
    schema: 'medium',
    inputs: pool(project),
    expect: same,
    rejects: samples.medium.rejects,
  },
  'array-1000': {
    description: 'array of 1000 three-key strict objects',
    schema: 'array',
    inputs: pool((i) => Array.from({ length: 1000 }, (_, n) => row(i * 1000 + n)), 8),
    expect: same,
    rejects: [{}, [row(1), { ...row(2), id: 'x' }], [{ ...row(1), extra: 1 }]],
  },
  'union-tagged': {
    description: 'last of 6 branches told apart by a `type` literal',
    schema: 'unionTagged',
    inputs: pool((i) => ({ type: 'f', id: i, f: `value ${i}` })),
    expect: same,
    rejects: [
      { type: 'g', id: 1, f: 'x' },
      { type: 'f', id: 1, e: 'x' },
      { type: 'f', id: 1 },
    ],
  },
  'union-plain': {
    description: 'last of 6 branches with no tag',
    schema: 'unionPlain',
    inputs: pool((i) => ({ width: i, height: i + 1 })),
    expect: same,
    rejects: [1, { width: 1 }, { radius: 'x' }, { width: 1, height: 1, radius: 1 }],
  },
  'fail-shallow': {
    description: 'the flat object with one wrong value: 1 issue',
    schema: 'flat',
    inputs: pool((i) => ({ ...flat(i), [['name', 'score', 'zip', 'age'][i % 4]!]: null })),
    expect: { issues: 1 },
    rejects: [],
  },
  'fail-deep': {
    description:
      '10 groups of 5 items with 2 wrong values each: 100 issues, the most tiny reports, so no library drops any',
    schema: 'deep',
    inputs: pool(
      (i) => ({
        groups: Array.from({ length: 10 }, (_, g) => ({
          items: Array.from({ length: 5 }, (__, n) => ({ id: `${i}`, name: g * n, ok: true })),
        })),
      }),
      16,
    ),
    expect: { issues: 100 },
    rejects: [],
  },
}
