/**
 * `interpret` specifies what the parser that `build` makes must return. To make a shared bug unlikely,
 * import nothing from `src` here but `Fail`.
 */
import { Fail } from '../src/index.ts'

export type Primitive = string | number | bigint | boolean | symbol | null | undefined
export type Field = { key: string; optional: boolean; schema: Schema }
export type Branch = { tag: string; schema: Schema }
export type Schema =
  | { kind: 'unknown' | 'string' | 'number' | 'boolean' }
  | { kind: 'literal'; values: Primitive[] }
  | { kind: 'array'; item: Schema }
  | { kind: 'tuple'; items: Schema[] }
  | { kind: 'object'; fields: Field[]; strip: boolean }
  | { kind: 'record'; value: Schema }
  | { kind: 'union'; members: Schema[] }
  | { kind: 'tagged'; key: string; branches: Branch[] }
  | { kind: 'recursive'; body: Schema }
  /** Stands for the nearest `recursive` around it. */
  | { kind: 'self' }
  | { kind: 'refine'; of: Schema; rule: 'truthy' | 'short' | 'never' }
  | { kind: 'transform'; of: Schema; into: 'wrapped' | 'typeof' | 'undefined' }
  | { kind: 'pipe'; of: Schema; next: Schema }

export type Kind = Schema['kind']

export const isTooLong = (value: unknown) =>
  (typeof value === 'string' || Array.isArray(value)) && value.length > 2

type Data = { code?: string; values?: readonly unknown[] }
export type Complaint = Data & { message: string; path: PropertyKey[] }
export type Verdict = { ok: true; value: unknown } | { ok: false; complaints: Complaint[] }

/** Containers the specification says are newly made. Any other object must be the input's own. */
const made = new WeakSet()
const make = <T extends object>(container: T): T => (made.add(container), container)

const accept = (value: unknown): Verdict => ({ ok: true, value })
const reject = (message: string, data?: Data): Verdict => ({
  ok: false,
  complaints: [{ message, path: [], ...data }],
})
const rejectOneOf = (options: string[]) =>
  reject('expected ' + options.join(' | '), { code: 'expected one of', values: options })

function combine(
  parts: [PropertyKey, Verdict][],
  assemble: (values: unknown[]) => object,
): Verdict {
  // Not the same as having complaints: `union()` rejects without giving any.
  const accepted = parts.every(([, part]) => part.ok)
  const complaints = parts.flatMap(([key, part]) =>
    part.ok ? [] : part.complaints.map((c) => ({ ...c, path: [key, ...c.path] })),
  )
  return accepted
    ? accept(make(assemble(parts.map(([, part]) => part.ok && part.value))))
    : { ok: false, complaints }
}

const prototypes = (value: object): object[] => {
  const parent: object | null = Object.getPrototypeOf(value)
  return parent === null ? [] : [parent, ...prototypes(parent)]
}

function interpretObject(
  input: unknown,
  verdict: (entries: Map<string, unknown>) => Verdict,
): Verdict {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    return reject('expected object')
  if (prototypes(input).length > 1) return reject('expected plain object')
  return verdict(new Map(Object.entries(input)))
}

const containers = new Set<Kind>(['array', 'tuple', 'record', 'object'])

/**
 * Leaves out the limit on issues.
 *
 * `room` is how many more containers may nest. Nothing but the schema, the input and `room` may affect
 * the verdict.
 */
export function interpret(schema: Schema, input: unknown, room = Infinity, self?: Schema): Verdict {
  const inner = (part: Schema, value: unknown) => interpret(part, value, room, self)
  const child = (part: Schema, value: unknown) => interpret(part, value, room - 1, self)
  if (room <= 0 && containers.has(schema.kind) && typeof input === 'object' && input !== null)
    return reject('nested too deeply')
  switch (schema.kind) {
    case 'unknown':
      return input instanceof Fail
        ? {
            ok: false,
            complaints: input.issues.map((i) => ({ ...i, path: [...i.path] })),
          }
        : accept(input)
    case 'string':
      return typeof input === 'string' ? accept(input) : reject('expected string')
    case 'number':
      return typeof input === 'number' && input - input === 0
        ? accept(input)
        : reject('expected number')
    case 'boolean':
      return input === true || input === false ? accept(input) : reject('expected boolean')
    case 'literal':
      return new Set<unknown>(schema.values).has(input)
        ? accept(input)
        : rejectOneOf(schema.values.map(String))
    case 'array':
      if (!Array.isArray(input)) return reject('expected array')
      return combine(
        Array.from(input, (value, i) => [i, child(schema.item, value)]),
        (values) => values,
      )
    case 'tuple': {
      const { items } = schema
      if (!Array.isArray(input) || input.length !== items.length)
        return reject('expected array of length ' + items.length, {
          code: 'expected length',
          values: [items.length],
        })
      return combine(
        items.map((item, i) => [i, child(item, input[i])]),
        (values) => values,
      )
    }
    case 'record':
      return interpretObject(input, (entries) => {
        const keys = [...entries.keys()]
        return combine(
          keys.map((key) => [key, child(schema.value, entries.get(key))]),
          (values) => Object.fromEntries(keys.map((key, i) => [key, values[i]])),
        )
      })
    case 'object':
      return interpretObject(input, (entries) => {
        const present = schema.fields.filter((f) => entries.has(f.key))
        const absent = schema.fields.filter((f) => !entries.has(f.key) && !f.optional)
        const surplus = [...entries.keys()].filter((key) =>
          schema.fields.every((f) => f.key !== key),
        )
        return combine(
          [
            ...present.map((f): [string, Verdict] => [f.key, child(f.schema, entries.get(f.key))]),
            ...absent.map((f): [string, Verdict] => [f.key, reject('missing key')]),
            ...(schema.strip ? [] : surplus).map((key): [string, Verdict] => [
              key,
              reject('unexpected key'),
            ]),
          ],
          (values) => Object.fromEntries(present.map((f, i) => [f.key, values[i]])),
        )
      })
    case 'union': {
      const verdicts = schema.members.map((member) => inner(member, input))
      return (
        verdicts.find((v) => v.ok) ?? {
          ok: false,
          complaints: verdicts.flatMap((v) => (v.ok ? [] : v.complaints)),
        }
      )
    }
    case 'tagged': {
      const { key, branches } = schema
      const present =
        input !== null && input !== undefined && Reflect.ownKeys(Object(input)).includes(key)
      const tag = present ? (input as Record<string, unknown>)[key] : undefined
      const branch = branches.find((b) => b.tag === tag)
      if (branch) return inner(branch.schema, input)
      const verdict = rejectOneOf(branches.map((b) => b.tag))
      return verdict.ok
        ? verdict
        : { ok: false, complaints: verdict.complaints.map((c) => ({ ...c, path: [key] })) }
    }
    case 'recursive':
      return interpret(schema.body, input, room, schema)
    case 'self':
      return interpret(self!, input, room)
    case 'pipe': {
      const first = inner(schema.of, input)
      return first.ok ? inner(schema.next, first.value) : first
    }
    case 'refine': {
      const first = inner(schema.of, input)
      if (!first.ok) return first
      if (schema.rule === 'truthy') return first.value ? first : reject('falsy')
      if (schema.rule === 'short') return isTooLong(first.value) ? reject('too long') : first
      return { ok: false, complaints: [{ message: 'never', path: ['deep', 0] }] }
    }
    case 'transform': {
      const first = inner(schema.of, input)
      if (!first.ok) return first
      if (schema.into === 'wrapped') return accept(make([first.value]))
      return accept(schema.into === 'typeof' ? typeof first.value : undefined)
    }
  }
}

type Described = Data & { message: string; path: readonly PropertyKey[] }
const describeIssue = (issue: Described) =>
  // `typeof` tells the array index 0 from the object key '0'.
  [
    ...issue.path.map((step) => `${typeof step} ${String(step)}`),
    issue.message,
    JSON.stringify([issue.code, issue.values]),
  ].join(' / ')

const multiset = (issues: readonly Described[]) =>
  issues.map((issue) => describeIssue(issue)).toSorted()

function valueDifference(actual: unknown, expected: unknown, at: string): string | undefined {
  if (typeof expected !== 'object' || expected === null || !made.has(expected))
    return Object.is(actual, expected) ? undefined : `${at} is not the input's own value`
  if (typeof actual !== 'object' || actual === null) return `${at} is not a container`
  if (Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected))
    return `${at} has the wrong prototype`
  const wanted = Reflect.ownKeys(expected)
  const got = Reflect.ownKeys(actual)
  if (got.length !== wanted.length || !wanted.every((key) => got.includes(key)))
    return `${at} has keys [${got.map(String)}], not [${wanted.map(String)}]`
  for (const key of wanted) {
    const a = Object.getOwnPropertyDescriptor(actual, key)!
    const e = Object.getOwnPropertyDescriptor(expected, key)!
    const where = `${at}[${String(key)}]`
    if (
      a.get ||
      a.writable !== e.writable ||
      a.enumerable !== e.enumerable ||
      a.configurable !== e.configurable
    )
      return `${where} is not an ordinary property`
    const inner = valueDifference(a.value, e.value, where)
    if (inner !== undefined) return inner
  }
  return undefined
}

export function difference(actual: unknown, expected: Verdict): string | undefined {
  if (!expected.ok) {
    if (!(actual instanceof Fail))
      return `accepted, but should fail with ${multiset(expected.complaints)}`
    if (expected.complaints.length > 100) {
      // The library may drop some, and which ones depends on their order.
      const left = multiset(expected.complaints)
      const invented = multiset(actual.issues).filter((issue) => {
        const i = left.indexOf(issue)
        if (i >= 0) left.splice(i, 1)
        return i < 0
      })
      if (actual.issues.length === 0) return 'rejected without a reason'
      return invented.length > 0
        ? `issues that should not be there:\n${invented.join('\n')}`
        : undefined
    }
    const got = multiset(actual.issues).join('\n')
    const wanted = multiset(expected.complaints).join('\n')
    return got === wanted ? undefined : `issues are\n${got}\nnot\n${wanted}`
  }
  if (actual instanceof Fail) return `rejected with\n${multiset(actual.issues).join('\n')}`
  return valueDifference(actual, expected.value, 'output')
}

export function show(schema: Schema): string {
  const all = (schemas: Schema[]) => schemas.map((member) => show(member)).join(', ')
  switch (schema.kind) {
    case 'literal':
      return `literal(${schema.values.map((v) => (typeof v === 'string' ? JSON.stringify(v) : Object.is(v, -0) ? '-0' : typeof v === 'bigint' ? `${v}n` : String(v))).join(', ')})`
    case 'array':
      return `array(${show(schema.item)})`
    case 'tuple':
      return `tuple(${all(schema.items)})`
    case 'record':
      return `record(${show(schema.value)})`
    case 'union':
      return `union(${all(schema.members)})`
    case 'tagged':
      return `tagged(${JSON.stringify(schema.key)}, { ${schema.branches.map((b) => `[${JSON.stringify(b.tag)}]: ${show(b.schema)}`).join(', ')} })`
    case 'recursive':
      return `recursive(${show(schema.body)})`
    case 'self':
      return 'self()'
    case 'pipe':
      return `pipe(${show(schema.of)}, ${show(schema.next)})`
    case 'refine':
      return `pipe(${show(schema.of)}, ${schema.rule})`
    case 'transform':
      return `pipe(${show(schema.of)}, to ${schema.into})`
    case 'object': {
      const fields = schema.fields.map(
        (f) =>
          `[${JSON.stringify(f.key)}]: ${f.optional ? `optional(${show(f.schema)})` : show(f.schema)}`,
      )
      return `object({ ${fields.join(', ')} }${schema.strip ? ", 'strip'" : ''})`
    }
    default:
      return schema.kind
  }
}
