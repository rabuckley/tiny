// Checked by `pnpm typecheck`. Nothing here runs.
import {
  array,
  check,
  boolean,
  Fail,
  fail,
  type Infer,
  literal,
  number,
  object,
  optional,
  parse,
  type Parser,
  pipe,
  record,
  string,
  tagged,
  tuple,
  union,
  unknown,
} from '../src/index.ts'

// Unlike mutual assignability, this tells apart `any`, `readonly`, optional keys and intersections
// that have not been flattened.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

type Output<P> = P extends Parser<unknown> ? Infer<P> : 'not a parser'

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

outputOf(pipe(string, (s) => s.length)).is<number>()
outputOf(pipe(string, (s) => (s ? s : fail('expected non-empty string')))).is<string>()
outputOf(pipe(unknown, string)).is<string>()

type UserId = string & { readonly brand: 'UserId' }
const userId = pipe(string, (s) => (s.startsWith('u_') ? (s as UserId) : fail('expected user id')))
outputOf(userId).is<UserId>()
outputOf(object({ id: userId })).is<{ id: UserId }>()

declare const isHex: (value: string) => value is `#${string}`
outputOf(pipe(string, (s) => (isHex(s) ? s : fail('expected hex colour')))).is<`#${string}`>()

outputOf(check(string, (s) => s.length > 3, 'too short')).is<string>()
outputOf(check(string, isHex, 'expected hex colour')).is<`#${string}`>()
outputOf(check(union(string, number), (v) => typeof v === 'string', 'expected text')).is<string>()
const atLeast = <T extends number>(parser: Parser<T>, least: number) =>
  check(parser, (n) => n >= least, 'too low')
outputOf(atLeast(number, 1)).is<number>()
// @ts-expect-error a predicate cannot be asynchronous
check(string, () => Promise.resolve(true), 'no')
// @ts-expect-error or return nothing
check(string, () => {}, 'no')
// @ts-expect-error or return a Fail
check(string, (s) => (s ? true : fail('no')), 'no')

// An asynchronous `pipe` step does not make a parser
// @ts-expect-error
array(pipe(string, (s) => Promise.resolve(s)))
// @ts-expect-error
pipe(string, (s) => Promise.resolve(s ? s : fail('no')))('x')
declare const thenable: PromiseLike<string>
// @ts-expect-error nor does one that returns some other thenable
array(pipe(string, () => thenable))
outputOf(pipe(string, (s) => s || null)).is<string | null>()
outputOf(pipe(string, (s) => s || undefined)).is<string | undefined>()
outputOf(pipe(string, (): unknown => 1)).is<unknown>()
outputOf(pipe(string, (): any => 1)).is<any>()
outputOf(pipe(string, () => fail('no'))).is<never>()
const same = <T>(parser: Parser<T>): Parser<T> => pipe(parser, (value) => value)
outputOf(same(string)).is<string>()

// @ts-expect-error `next` receives the parsed type
pipe(string, (n: number) => n)

outputOf((value: unknown) => (value instanceof Date ? value : fail('expected Date'))).is<Date>()
// @ts-expect-error a parser must accept any input
array((value: string) => value)

type Tree = { value: number; children: Tree[] }
const tree = (value: unknown): Tree | Fail => node(value)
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
result.id
if (result instanceof Fail) result.issues[0]?.path satisfies readonly PropertyKey[] | undefined
else result satisfies User

const parsedUser = parse(user, input)
// Not `satisfies`, which lets `any` through
const parsedExactly: Equal<typeof parsedUser, User> = true

// A user type that looks like `Fail` is not mistaken for one
type Report = { readonly issues: readonly { message: string; path: PropertyKey[] }[] }
declare const report: Parser<Report>
outputOf(report).is<Report>()
outputOf(object({ report })).is<{ report: Report }>()
// @ts-expect-error nor can one be passed off as a Fail
const lookalike: Fail = { issues: [] }

// `optional` marks a key; it is not a parser
// @ts-expect-error
array(optional(string))
// @ts-expect-error
union(string, optional(string))
// @ts-expect-error
parse(optional(string), input)
// @ts-expect-error
optional(optional(string))
