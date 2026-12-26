// Checked by `pnpm typecheck`. Nothing here runs.
import {
  array,
  check,
  boolean,
  type Fail,
  fail,
  type Infer,
  literal,
  number,
  object,
  ok,
  optional,
  parse,
  type Parser,
  type Result,
  type Shape,
  pipe,
  record,
  string,
  tagged,
  tuple,
  union,
  unknown,
} from '../src/index.ts'
import { standard } from '../src/standard.ts'

// Unlike mutual assignability, this tells apart `any`, `readonly`, optional keys and intersections
// that have not been flattened.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

type Output<P> = P extends Parser ? Infer<P> : 'not a parser'

declare const outputOf: <P>(parser: P) => {
  is<Expected>(
    ...mismatch: Equal<Output<P>, Expected> extends true ? [] : [actual: Output<P>]
  ): void
}

declare const input: unknown

// @ts-expect-error the helper itself notices a mismatch
outputOf(string).is<number>()
// @ts-expect-error the helper itself notices a readonly modifier
outputOf(object({ a: string })).is<{ readonly a: string }>()

outputOf(string).is<string>()
outputOf(number).is<number>()
outputOf(boolean).is<boolean>()
outputOf(unknown).is<unknown>()

const tag: unique symbol = Symbol()
outputOf(literal('a', 1, 2n, true, null, undefined)).is<'a' | 1 | 2n | true | null | undefined>()
outputOf(literal(tag)).is<typeof tag>()
outputOf(literal()).is<never>()
// @ts-expect-error only primitives can be compared by value
literal({})

outputOf(array(string)).is<string[]>()
outputOf(array(array(union(string, number)))).is<(string | number)[][]>()
const dictionary = parse(record(number), input)
dictionary satisfies Record<string, number>
dictionary.toString satisfies number | undefined
dictionary.constructor satisfies number | undefined
// @ts-expect-error even standard method names are optional data in a dictionary
dictionary.toString()
outputOf(tuple(string, number)).is<[string, number]>()
outputOf(tuple()).is<[]>()
outputOf(union()).is<never>()

const user = object({
  id: number,
  name: optional(string),
  nick: optional(union(string, literal(undefined))),
  address: object({ zip: optional(string) }),
})
type User = {
  id: number
  address: { zip?: string }
  name?: string
  nick?: string | undefined
}
outputOf(user).is<User>()
outputOf(object({})).is<{}>()
outputOf(object({ a: string }, 'strip')).is<{ a: string }>()
// @ts-expect-error 'strip' is the only alternative to strict
object({}, 'passthrough')

const absent: Infer<typeof user> = { id: 1, address: {} }
// @ts-expect-error name may be absent, not undefined
const presentUndefined: Infer<typeof user> = { id: 1, address: {}, name: undefined }

const shape = { a: string, b: optional(string) } as const
outputOf(object(shape)).is<{ a: string; b?: string }>()
const parsers = [string, number] as const
outputOf(tuple(...parsers)).is<[string, number]>()

declare const anything: Parser<any>
outputOf(anything).is<any>()
outputOf(object({ a: unknown, b: anything, c: optional(unknown), d: optional(anything) })).is<{
  a: unknown
  b: any
  c?: unknown
  d?: any
}>()
outputOf(array(unknown)).is<unknown[]>()
outputOf(union(string, unknown)).is<unknown>()

// @ts-expect-error a successful result must carry its own issues discriminator
array(() => ({ value: 1 }))
outputOf(pipe(string, (s) => ok(s.length))).is<number>()
outputOf(pipe(string, (s) => (s ? ok(s) : fail('expected non-empty string')))).is<string>()
outputOf(pipe(unknown, string)).is<string>()

type UserId = string & { readonly brand: 'UserId' }
const userId = pipe(string, (s) =>
  s.startsWith('u_') ? ok(s as UserId) : fail('expected user id'),
)
outputOf(userId).is<UserId>()
outputOf(object({ id: userId })).is<{ id: UserId }>()

declare const isHex: (value: string) => value is `#${string}`
outputOf(pipe(string, (s) => (isHex(s) ? ok(s) : fail('expected hex colour')))).is<`#${string}`>()

outputOf(check(string, (s) => s.length > 3, 'too short')).is<string>()
outputOf(check(string, isHex, 'expected hex colour')).is<`#${string}`>()
outputOf(check(union(string, number), (v) => typeof v === 'string', 'expected text')).is<string>()
declare const isPromise: (value: unknown) => value is Promise<string>
declare const isMaybePromise: (value: unknown) => value is PromiseLike<string> | null
declare const isFactory: (value: unknown) => value is (() => Promise<string>) | null
outputOf(check(unknown, isPromise, 'no')).is<Promise<string>>()
outputOf(check(unknown, isMaybePromise, 'no')).is<PromiseLike<string> | null>()
outputOf(check(unknown, isFactory, 'no')).is<(() => Promise<string>) | null>()
const atLeast = <T extends number>(parser: Parser<T>, least: number) =>
  check(parser, (n) => n >= least, 'too low')
outputOf(atLeast(number, 1)).is<number>()
const oneOf = <T extends string>(keys: readonly T[]) =>
  check(string, (s): s is T => keys.includes(s as T), 'invalid')
outputOf(oneOf(['a', 'b'])).is<'a' | 'b'>()
const constant =
  <T extends number>(n: T): Parser<T> =>
  () =>
    ok(n)
outputOf(constant(1)).is<1>()
// @ts-expect-error a predicate cannot be asynchronous
check(string, () => Promise.resolve(true), 'no')
// @ts-expect-error or return nothing
check(string, () => {}, 'no')
// @ts-expect-error or return a Fail
check(string, (s) => (s ? true : fail('no')), 'no')

// @ts-expect-error a transform must wrap a successful value
pipe(string, (s) => s.length)
// @ts-expect-error a pipe step must return its result synchronously
pipe(string, (s) => Promise.resolve(s ? ok(s) : fail('no')))
declare const thenable: PromiseLike<string>
// @ts-expect-error nor does one that returns some other thenable
array(pipe(string, () => thenable))
// @ts-expect-error the promise can hide a failure on just one branch
pipe(string, (s) => (s ? Promise.resolve(fail('no')) : ok(null)))('x')
// @ts-expect-error mixed results include custom thenables too
object({ value: pipe(string, (s) => (s ? ok(s) : thenable)) })
outputOf(pipe(string, () => ok(thenable))).is<PromiseLike<string>>()
outputOf(pipe(string, () => ok(() => thenable))).is<() => PromiseLike<string>>()
outputOf(pipe(string, () => ok({ then: 1 }))).is<{ then: number }>()
declare const scalar: string | number | null
outputOf(pipe(string, () => ok(scalar))).is<typeof scalar>()
outputOf(array(() => ok(scalar))).is<(typeof scalar)[]>()
outputOf(pipe(string, (s) => (s ? ok(s) : ok(0)))).is<string | number>()
const mixed = (x: unknown) => (x === null ? ok('a') : ok(0))
const parsedMixed = parse(mixed, input)
const exactMixed: Equal<typeof parsedMixed, string | number> = true
outputOf(standard(mixed)).is<string | number>()
outputOf(pipe(mixed, (x) => ok(x))).is<string | number>()
outputOf(check(mixed, (x) => typeof x === 'string', 'expected text')).is<string>()
outputOf(array(mixed)).is<(string | number)[]>()
outputOf(object({ field: optional(mixed) })).is<{ field?: string | number }>()
const entries = parse(record(mixed), input)
const exactEntry: Equal<(typeof entries)[string], string | number> = true
outputOf(pipe(string, (s) => ok(s || null))).is<string | null>()
outputOf(pipe(string, (s) => ok(s || undefined))).is<string | undefined>()
outputOf(pipe(string, () => ok(input))).is<unknown>()
outputOf(pipe(string, () => ok<any>(1))).is<any>()
outputOf(pipe(string, () => fail('no'))).is<never>()
const same = <T>(parser: Parser<T>): Parser<T> => pipe(parser, (value) => ok(value))
outputOf(same(string)).is<string>()
const withDefault =
  <T>(parser: Parser<T>, fallback: T): Parser<T> =>
  (value) =>
    value === undefined ? ok(fallback) : parser(value)
const map = <A, B>(parser: Parser<A>, transform: (value: A) => B): Parser<B> =>
  pipe(parser, (value) => ok(transform(value)))
outputOf(withDefault(string, 'guest')).is<string>()
outputOf(map(string, (s) => s.length)).is<number>()
const boxed = <T>(parser: Parser<T>) => object({ value: parser })
outputOf(boxed(string)).is<{ value: string }>()
const struct = <S extends Shape>(fields: S) => object(fields)
outputOf(struct({ key: optional(number) })).is<{ key?: number }>()
const either = <P extends readonly Parser[]>(...items: P) => union(...items)
outputOf(either(number, string)).is<number | string>()

const later = () => Promise.resolve(fail('no'))
const sometimes = (value: unknown) => (value === null ? ok(null) : thenable)
// @ts-expect-error explicitly annotating a parser cannot opt in to async validation
const declared: Parser<Promise<Fail>> = later
// @ts-expect-error the first parser must be synchronous too
pipe(later, () => ok(1))
// @ts-expect-error a predicate must receive the parsed value synchronously
check(sometimes, () => true, 'no')
// @ts-expect-error parse cannot throw a failure hidden in a promise
void parse(later, input)
// @ts-expect-error standard still takes a synchronous parser
standard(sometimes)
// @ts-expect-error the item parser cannot return a promise
array(sometimes)
// @ts-expect-error every item parser must be synchronous
tuple(unknown, later)
// @ts-expect-error every member must be synchronous even beside unknown
union(unknown, later)
// @ts-expect-error every branch must be synchronous
tagged('type', { a: unknown, b: sometimes })
// @ts-expect-error the entry parser cannot return a promise
record(later)
// @ts-expect-error a field parser cannot return a promise
object({ a: unknown, b: later })
// @ts-expect-error structural optional fields also have to be synchronous
object({ a: { optional: sometimes } })
// @ts-expect-error async parsers cannot be made optional
optional(later)

// @ts-expect-error `next` receives the parsed type
pipe(string, (n: number) => ok(n))

outputOf((value: unknown) => (value instanceof Date ? ok(value) : fail('expected Date'))).is<Date>()
// @ts-expect-error a parser must accept any input
array((value: string) => ok(value))

type Tree = { value: number; children: Tree[] }
const tree = (value: unknown): Result<Tree> => node(value)
const node = object({ value: number, children: array(tree) })
outputOf(tree).is<Tree>()
outputOf(node).is<{ value: number; children: Tree[] }>()

const shapeOf = union(
  object({ kind: literal('circle'), radius: number }),
  object({ kind: literal('square'), side: number }),
)
outputOf(shapeOf).is<{ kind: 'circle'; radius: number } | { kind: 'square'; side: number }>()
const area = (value: Infer<typeof shapeOf>): number => {
  switch (value.kind) {
    case 'circle':
      return value.radius ** 2 * Math.PI
    case 'square':
      return value.side ** 2
  }
}

const circle = object({ type: literal('circle'), radius: number })
const square = object({ type: literal('square'), side: number })
type Circle = { type: 'circle'; radius: number }
type Square = { type: 'square'; side: number }
outputOf(tagged('type', { circle, square })).is<Circle | Square>()
outputOf(tagged('type', {})).is<never>()
declare const flag: boolean
outputOf(tagged('type', { circle, ...(flag ? { square } : {}) })).is<Circle | Square>()
declare const maybeSquare: { circle: typeof circle; square?: typeof square }
outputOf(tagged('type', maybeSquare)).is<Circle | Square>()

const result = user(input)
// @ts-expect-error it may be a Fail
result.value.id
if (result.issues) result.issues[0]?.path satisfies readonly PropertyKey[] | undefined
else result.value satisfies User

const parsedUser = parse(user, input)
// Not `satisfies`, which lets `any` through
const parsedExactly: Equal<typeof parsedUser, User> = true

// A user type that looks like `Fail` is not mistaken for one
type Report = { readonly issues: readonly { message: string; path: PropertyKey[] }[] }
declare const report: Parser<Report>
outputOf(report).is<Report>()
outputOf(pipe(string, () => ok(fail('no')))).is<Fail>()
outputOf(object({ report })).is<{ report: Report }>()
outputOf(() => ({ issues: [], value: 1 })).is<never>()

// `optional` marks a key; it is not a parser
// @ts-expect-error
array(optional(string))
// @ts-expect-error
union(string, optional(string))
// @ts-expect-error
parse(optional(string), input)
// @ts-expect-error
optional(optional(string))
