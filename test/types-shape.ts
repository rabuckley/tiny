import {
  number,
  object,
  optional,
  string,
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

const plain = object({ a: string, b: optional(number) })
check<Equal<Infer<typeof plain>, { a: string; b?: number }>>()
