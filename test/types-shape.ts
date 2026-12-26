import {
  number,
  object,
  ok,
  optional,
  string,
  tagged,
  type Infer,
  type Optional,
  type Parser,
  type Shape,
} from '../src/index.ts'

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const check = <_ extends true>() => {}

declare const either: Parser<string> | Optional<string>
const a = object({ a: either })
check<Equal<Infer<typeof a>, { a?: string }>>()

declare const widened: Shape
const b = object(widened)
check<Equal<Infer<typeof b>[string], unknown>>()

declare const partial: { a: Parser<string>; b?: Parser<number> }
const c = object(partial)
check<Equal<Infer<typeof c>, { a: string; b?: number }>>()

const both = object({ a: Object.assign((input: unknown) => string(input), { optional: number }) })
check<Equal<Infer<typeof both>, { a: string }>>()
const asyncField = Object.assign(() => Promise.resolve(ok(1)), { optional: number })
// @ts-expect-error a callable field is always used as the parser itself
object({ a: asyncField })

const plain = object({ a: string, b: optional(number) })
check<Equal<Infer<typeof plain>, { a: string; b?: number }>>()
const structural = object({ a: { optional: number } })
check<Equal<Infer<typeof structural>, { a?: number }>>()

const key = Symbol('key')
// @ts-expect-error A symbol can never be read from the input.
object({ [key]: number })
const mixed = { a: string, [key]: optional(string) }
// @ts-expect-error Optional symbols cannot be declared through a variable either.
object(mixed, 'strip')
// @ts-expect-error Only strings can select a branch.
tagged('kind', { [key]: number })
const numeric = object({ 0: number, 1: optional(string) })
check<Equal<Infer<typeof numeric>, { 0: number; 1?: string }>>()

const shadowed = object({ toString: optional(number) })
declare const value: Infer<typeof shadowed>
value.toString?.toFixed(0)
// @ts-expect-error this object has no inherited methods
value.valueOf()
