import * as fc from 'fast-check'
import { isDeepStrictEqual } from 'node:util'
import * as v from 'valibot'
import { z } from 'zod'
import {
  Fail,
  fail,
  number,
  object,
  optional,
  parse,
  pipe,
  record,
  union,
  unknown,
  type Issue,
  type Parser,
} from '../src/index.ts'
import { cases, hostile, inputs, pipeKinds, schemas, type Case } from './arbitraries.ts'
import { build } from './build.ts'
import { difference, interpret, isTooLong, show, type Schema } from './model.ts'

/** Keyed by property, and by the kind of the outermost schema. */
export const tally = new Map<string, { accepted: number; rejected: number }>()
const count = (name: string, result: unknown) => {
  const entry = tally.get(name) ?? { accepted: 0, rejected: 0 }
  entry[result instanceof Fail ? 'rejected' : 'accepted']++
  tally.set(name, entry)
}

export const messagesUnseen = new Set([
  'expected string',
  'expected number',
  'expected boolean',
  'expected array',
  'expected array of length 2',
  'expected object',
  'expected plain object',
  'missing key',
  'unexpected key',
  'falsy',
  'too long',
  'never',
  'a Fail as input',
])

function insist(condition: unknown, complaint: string, schema?: Schema): asserts condition {
  if (!condition) throw new Error(schema ? `${complaint}\nschema: ${show(schema)}` : complaint)
}

const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function'

function reachable(value: unknown, seen = new Set<object>()): Set<object> {
  if (!isObject(value) || seen.has(value)) return seen
  seen.add(value)
  for (const key of Reflect.ownKeys(value)) {
    const property = Object.getOwnPropertyDescriptor(value, key)!
    // Hidden getters are built-in ones, such as `arguments.callee`, which may throw.
    if (!property.get || property.enumerable === true) reachable(Reflect.get(value, key), seen)
  }
  return seen
}

const snapshot = (value: unknown): unknown[] =>
  [...reachable(value)].flatMap((o) => [
    o,
    Object.getPrototypeOf(o),
    Object.isExtensible(o),
    ...Reflect.ownKeys(o).flatMap((key) => {
      const d = Object.getOwnPropertyDescriptor(o, key)!
      return [key, d.value, d.get, d.set, d.writable, d.enumerable, d.configurable]
    }),
  ])
const identical = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((x, i) => Object.is(x, b[i]))

const issuesOf = (result: unknown): readonly Issue[] =>
  result instanceof Fail ? result.issues : []

/** Unlike `difference`, compares the order of issues too. */
const agree = (a: unknown, b: unknown) =>
  a instanceof Fail === b instanceof Fail &&
  (a instanceof Fail ? isDeepStrictEqual(issuesOf(a), issuesOf(b)) : isDeepStrictEqual(a, b))

const matchesModel = ({ schema, input }: Case) => {
  const result = build(schema)(input)
  const problem = difference(result, interpret(schema, input))
  insist(problem === undefined, problem ?? '', schema)
  return result
}

function polluted<T>(body: () => T): T {
  Object.defineProperty(Object.prototype, 'a', {
    value: 'polluted',
    enumerable: true,
    configurable: true,
    writable: true,
  })
  try {
    return body()
  } finally {
    delete (Object.prototype as { a?: unknown }).a
  }
}

const withoutChoicesOrPipes = { without: ['union', 'tagged', ...pipeKinds] } as const

const property = <T>(name: string, arbitrary: fc.Arbitrary<T>, check: (value: T) => void) => ({
  name,
  assert: (parameters: fc.Parameters<[T]>): Promise<void> =>
    fc.assert(
      fc.property(arbitrary, (value) => {
        check(value)
      }),
      parameters,
    ),
})

export const properties = [
  property('agrees with the model', cases(), (c) => {
    const result = matchesModel(c)
    count('model', result)
    count(c.schema.kind, result)
    for (const { message } of issuesOf(result)) messagesUnseen.delete(message)
  }),

  property(
    'agrees with the model on input unrelated to the schema',
    fc.record({ schema: schemas({ depth: 1 }), input: hostile }),
    matchesModel,
  ),

  property('agrees with the model while Object.prototype is polluted', cases({ depth: 2 }), (c) => {
    polluted(() => matchesModel(c))
  }),

  // Some recursive schemas, such as a tuple of itself, accept nothing.
  property(
    'accepts input that is valid by construction, and returns an equal value',
    schemas({ inhabited: true, strict: true, without: ['recursive', ...pipeKinds] }).chain(
      (schema) => inputs(schema, { noise: 0 }).map((input) => ({ schema, input })),
    ),
    ({ schema, input }) => {
      const result = build(schema)(input)
      insist(
        !(result instanceof Fail),
        `rejected valid input: ${JSON.stringify(issuesOf(result))}`,
        schema,
      )
      insist(sameContent(result, input), 'the output differs from the input', schema)
    },
  ),

  // `'strip'` can break this, because an earlier member of a union or stage of a pipe may judge the
  // stripped value differently. So can `tagged`, which reads a tag that is not enumerable but may not
  // output it.
  property(
    'a schema that does not transform accepts its own output unchanged',
    fc.oneof(
      cases({ strict: true, without: ['transform', 'tagged'] }, 1),
      cases(withoutChoicesOrPipes, 1),
    ),
    ({ schema, input }) => {
      const parser = build(schema)
      const once = parser(input)
      count('own output', once)
      if (once instanceof Fail) return
      insist(agree(parser(once), once), 'a second parse gave another result', schema)
    },
  ),

  property('does not mutate its input', cases(), ({ schema, input }) => {
    const before = snapshot(input)
    build(schema)(input)
    insist(identical(before, snapshot(input)), 'the input changed', schema)
  }),

  property(
    'shares no container with its input, or with its other results',
    cases({ without: ['unknown'] }, 1),
    ({ schema, input }) => {
      const parser = build(schema)
      const result = parser(input)
      count('sharing', result)
      const others = new Set([...reachable(input), ...reachable(parser(input))])
      if (!(result instanceof Fail))
        insist(
          ![...reachable(result)].some((o) => o !== Object.prototype && others.has(o)),
          'a container is shared',
          schema,
        )
    },
  ),

  property(
    'outputs only the declared keys',
    cases({ depth: 2 }, 1).filter((c) => c.schema.kind === 'object'),
    ({ schema, input }) => {
      const result = build(schema)(input)
      count('declared keys', result)
      if (result instanceof Fail || schema.kind !== 'object') return
      const keys = Reflect.ownKeys(result as object)
      insist(
        keys.every((key) => schema.fields.some((f) => f.key === key)),
        'an undeclared key was output',
        schema,
      )
      insist(
        schema.fields.every((f) => f.optional || keys.includes(f.key)),
        'a required key is absent',
        schema,
      )
      for (const { key } of schema.fields)
        if (!keys.includes(key))
          insist(
            Reflect.get(result as object, key) === undefined,
            'an absent key has a value',
            schema,
          )
    },
  ),

  property(
    'the enumerability of a declared field never affects validation',
    fc.tuple(fc.string(), fc.boolean(), fc.boolean(), fc.oneof(fc.integer(), hostile)),
    ([key, required, present, value]) => {
      const field = required ? number : optional(number)
      const visible = { [key]: field }
      const hidden = Object.defineProperty({ ...visible }, key, { enumerable: false })
      const input = present ? { [key]: value } : {}
      insist(
        agree(object(visible)(input), object(hidden)(input)),
        'a hidden field changed the result',
      )
    },
  ),

  property(
    'record lookups return only parsed values or undefined',
    fc.tuple(
      fc.dictionary(fc.string(), fc.integer()),
      fc.constantFrom(...Object.getOwnPropertyNames(Object.prototype)),
      fc.boolean(),
    ),
    ([entries, key, present]) => {
      const input = { ...entries, ...(present && { [key]: 42 }) }
      const result = parse(record(number), input)
      insist(
        result[key] === Object.getOwnPropertyDescriptor(input, key)?.value,
        'record leaked a value',
      )
    },
  ),

  property(
    'translation metadata contributes only code and values',
    fc.record({
      code: fc.string(),
      values: fc.array(fc.integer()),
      message: fc.string(),
      path: hostile,
      other: hostile,
    }),
    (data) => {
      const { code, values } = data
      const result = fail('message', ['field'], data)
      insist(
        isDeepStrictEqual(result.issues, [{ message: 'message', path: ['field'], code, values }]),
        'unexpected issue data',
      )
    },
  ),

  // After `'strip'`, a later stage of a pipe reports on a value that is no longer the input. `tagged`
  // reports a tag that is absent, even from a primitive, as it does a wrong one.
  property(
    'every issue points at a place in the input',
    fc.oneof(
      cases({ without: ['tagged', ...pipeKinds] }, 10),
      cases({ strict: true, without: ['tagged', 'transform', 'refine'] }, 10),
    ),
    ({ schema, input }) => {
      if ([...reachable(input)].some((o) => o instanceof Fail)) return
      const result = build(schema)(input)
      count('paths', result)
      if (result instanceof Fail && !containsEmptyUnion(schema))
        insist(result.issues.length > 0, 'rejected without a reason', schema)
      for (const { message, path } of issuesOf(result)) {
        let at: unknown = input
        path.forEach((step, i) => {
          const container = at as object
          insist(isObject(container), `${String(step)} is a step into a primitive`, schema)
          insist(
            typeof step === (Array.isArray(container) ? 'number' : 'string'),
            'a step has the wrong type',
            schema,
          )
          const missing =
            !Array.isArray(container) &&
            !Object.prototype.propertyIsEnumerable.call(container, step)
          insist(
            missing === (message === 'missing key' && i === path.length - 1),
            `"${message}" at ${path.map(String)}`,
            schema,
          )
          at = Reflect.get(container, step)
        })
      }
    },
  ),

  property('is deterministic', cases(), ({ schema, input }) => {
    const parser = build(schema)
    const first = parser(input)
    insist(
      agree(first, parser(input)) && agree(first, build(schema)(input)),
      'results differ',
      schema,
    )
  }),

  // Reading twice would let a getter show the check one value and the caller another.
  property(
    'reads each property of an object once',
    fc.record({
      schema: schemas({ depth: 1, ...withoutChoicesOrPipes }),
      dictionary: fc.boolean(),
      entries: fc.dictionary(fc.constantFrom('a', 'b', '__proto__', 'toString'), hostile),
    }),
    ({ schema, dictionary, entries }) => {
      const reads: string[] = []
      const input = {}
      for (const [key, value] of Object.entries(entries))
        Object.defineProperty(input, key, { enumerable: true, get: () => (reads.push(key), value) })
      const part = build(schema)
      const keys = Object.keys(entries)
      const parser = dictionary
        ? record(part)
        : object(Object.fromEntries(keys.map((key) => [key, part])))
      parser(input)
      insist(isDeepStrictEqual(reads.toSorted(), keys.toSorted()), `reads were [${reads}]`, schema)
    },
  ),

  property(
    'pipe composes like functions',
    fc.tuple(cases({ depth: 2 }), schemas({ depth: 1 }), schemas({ depth: 1 })),
    ([{ schema, input }, second, third]) => {
      const [p, q, r] = [build(schema), build(second), build(third)]
      const result = p(input)
      count('pipe', result)
      if (!(input instanceof Fail))
        insist(agree(pipe(unknown, p)(input), result), 'left identity', schema)
      insist(agree(pipe(p, (value) => value)(input), result), 'right identity', schema)
      insist(agree(pipe(pipe(p, q), r)(input), pipe(p, pipe(q, r))(input)), 'associativity', schema)
      const received: unknown[] = []
      const piped = pipe(p, (value) => (received.push(value), 'next'))(input)
      insist(
        result instanceof Fail
          ? agree(piped, result) && received.length === 0
          : piped === 'next' && received.length === 1 && agree(received[0], result),
        'next must run exactly when the parser succeeds',
        schema,
      )
    },
  ),

  property(
    'union is its first member to match',
    fc.array(schemas({ depth: 1 }), { maxLength: 4 }).chain((members) =>
      fc.record({
        members: fc.constant(members),
        input:
          members.length > 0 ? fc.oneof(...members.map((m) => inputs(m, { noise: 10 }))) : hostile,
      }),
    ),
    ({ members, input }) => {
      const parsers = members.map((member) => build(member))
      count('first match', union(...parsers)(input))
      let calls = 0
      const counted = parsers.map(
        (parser): Parser<unknown> =>
          (value) => (calls++, parser(value)),
      )
      const actual = union(...counted)(input)
      const results = parsers.map((parser) => parser(input))
      const first = results.findIndex((result) => !(result instanceof Fail))
      insist(
        calls === (first < 0 ? parsers.length : first + 1),
        'members after a match must not run',
      )
      insist(
        agree(
          actual,
          first < 0 ? new Fail(results.flatMap((result) => issuesOf(result))) : results[first],
        ),
        `not the first match, for ${members.map((member) => show(member)).join(' or ')}`,
      )
    },
  ),

  property(
    'parse returns the result, or throws every issue',
    cases({ depth: 2 }),
    ({ schema, input }) => {
      const result = build(schema)(input)
      count('parse', result)
      let outcome: unknown
      let error: unknown
      try {
        outcome = parse(build(schema), input)
      } catch (thrown) {
        error = thrown
      }
      if (!(result instanceof Fail)) {
        insist(error === undefined && agree(outcome, result), 'parse gave another result', schema)
        return
      }
      const lines = result.issues.map((i) =>
        i.path.length > 0 ? `${i.path.map(String).join('.')}: ${i.message}` : i.message,
      )
      insist(
        error instanceof TypeError && error.message === lines.join('\n'),
        `threw ${error}`,
        schema,
      )
      insist(agree(error.cause, result), 'the cause is not the Fail', schema)
    },
  ),

  // `pipe` is left out because of a zod bug, which test/property.test.ts pins down.
  property(
    'accepts what zod accepts, with an equal result',
    cases({ shared: true, without: ['tagged', 'recursive', 'transform', 'pipe'] }),
    ({ schema, input }) => {
      const ours = build(schema)(input)
      count('zod', ours)
      const theirs = toZod(schema).safeParse(input)
      insist(
        theirs.success === !(ours instanceof Fail),
        `zod ${theirs.success ? 'accepts' : 'rejects'}`,
        schema,
      )
      if (theirs.success) insist(sameContent(ours, theirs.data), 'zod gives another result', schema)
    },
  ),

  property(
    'accepts what valibot accepts, with an equal result',
    cases({ shared: true, without: ['tagged', 'recursive', ...pipeKinds] }),
    ({ schema, input }) => {
      const ours = build(schema)(input)
      count('valibot', ours)
      const theirs = v.safeParse(toValibot(schema), input)
      insist(
        theirs.success === !(ours instanceof Fail),
        `valibot ${theirs.success ? 'accepts' : 'rejects'}`,
        schema,
      )
      if (theirs.success)
        insist(sameContent(ours, theirs.output), 'valibot gives another result', schema)
    },
  ),
]

const containsEmptyUnion = (schema: Schema): boolean => show(schema).includes('union()')

/** Ignores prototypes, property attributes, and symbol and hidden keys. */
function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    !a ||
    !b ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  const [x, y] = [new Map(Object.entries(a)), new Map(Object.entries(b))]
  return (
    x.size === y.size &&
    [...x].every(([key, value]) => y.has(key) && sameContent(value, y.get(key)))
  )
}

const rules = { truthy: Boolean, short: (value: unknown) => !isTooLong(value), never: () => false }

function toZod(schema: Schema): z.ZodType {
  switch (schema.kind) {
    case 'unknown':
      return z.unknown()
    case 'string':
      return z.string()
    case 'number':
      return z.number()
    case 'boolean':
      return z.boolean()
    case 'literal':
      return z.literal(schema.values as string[])
    case 'array':
      return z.array(toZod(schema.item))
    case 'tuple':
      return z.tuple(schema.items.map(toZod) as [z.ZodType])
    case 'record':
      return z.record(z.string(), toZod(schema.value))
    case 'union':
      return z.union(schema.members.map(toZod))
    case 'refine':
      return toZod(schema.of).refine(rules[schema.rule])
    case 'object': {
      const shape = Object.fromEntries(
        schema.fields.map((f) => {
          const field = toZod(f.schema)
          return [f.key, f.optional ? z.exactOptional(field) : field]
        }),
      )
      return schema.strip ? z.object(shape) : z.strictObject(shape)
    }
    case 'tagged':
    case 'recursive':
    case 'self':
    case 'transform':
    case 'pipe':
      throw new Error('not compared')
  }
}

/** Allows for the intended differences that test/property.test.ts pins down. */
function toValibot(schema: Schema): v.GenericSchema {
  const notArray = v.custom<any>((input) => !Array.isArray(input))
  switch (schema.kind) {
    case 'unknown':
      return v.unknown()
    case 'string':
      return v.string()
    case 'number':
      return v.pipe(v.number(), v.finite())
    case 'boolean':
      return v.boolean()
    case 'literal':
      return v.picklist(schema.values as string[])
    case 'array':
      return v.array(toValibot(schema.item))
    case 'tuple':
      return v.pipe(
        v.array(v.unknown()),
        v.length(schema.items.length),
        v.strictTuple(schema.items.map(toValibot)),
      )
    case 'record':
      return v.pipe(notArray, v.record(v.string(), toValibot(schema.value)))
    case 'union':
      return v.union(schema.members.map(toValibot))
    case 'object': {
      const shape = Object.fromEntries(
        schema.fields.map((f) => {
          const field = toValibot(f.schema)
          return [f.key, f.optional ? v.exactOptional(field) : field]
        }),
      )
      return v.pipe(notArray, schema.strip ? v.object(shape) : v.strictObject(shape))
    }
    case 'tagged':
    case 'recursive':
    case 'self':
    case 'refine':
    case 'transform':
    case 'pipe':
      throw new Error('not compared')
  }
}
