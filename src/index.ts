/** Each container reports at most 100 issues, and fewer if their paths are long. */
export type Issue = {
  readonly message: string
  readonly path: readonly PropertyKey[]
  /** Stays the same whatever `values` are. Built-in schemas set it only if `message` contains values. */
  readonly code?: string
  readonly values?: readonly unknown[]
}

export type IssueData = { readonly code: string; readonly values: readonly unknown[] }

/** Test for it with `instanceof`. Even `unknown` rejects an input that is a `Fail`. */
export type Fail = Failure

export type { Failure }

class Failure {
  declare private readonly brand: never
  readonly issues: readonly Issue[]
  constructor(issues: readonly Issue[]) {
    this.issues = issues
  }
}

export const Fail: typeof Failure = ((globalThis as { [key: symbol]: typeof Failure | undefined })[
  Symbol.for('tiny.Fail')
] ??= Failure)

/** `path` locates the value at fault, relative to the input of the parser that fails. */
export const fail = (message: string, path: readonly PropertyKey[] = [], data?: IssueData): Fail =>
  new Fail([{ message, path, ...data }])

// The fallback lets TypeScript prove that a generic such as T extends number is synchronous
// even when it cannot yet evaluate Extract. The valueOf member admits primitives.
type Sync<T> = T &
  ([Extract<T, PromiseLike<unknown>>] extends [never]
    ? unknown
    : { valueOf(): unknown; then?: never })

// Infer the whole result from the second signature. Inferring through Sync alone can
// pick just one member of a union, even when all its members are synchronous.
type Step<A, T> = ((value: A) => Sync<T> | Fail) & ((value: A) => T | Fail)

export type Parser<T> = Step<unknown, T>

// Infer each output separately, before a sibling returning unknown can hide a promise.
type Parsers<T> = { [K in keyof T]: Parser<T[K]> }
// Functions run as parsers even if they also expose an `optional` property.
type Fields<T> = {
  [K in keyof T]: Parser<T[K]> | (Optional<T[K]> & { [Symbol.hasInstance]?: never })
}

export type Infer<P extends Parser<unknown>> = P extends (input: unknown) => infer R
  ? Exclude<R, Fail>
  : never

export const unknown: Parser<unknown> = (input) => input

export const string: Parser<string> = (input) =>
  typeof input === 'string' ? input : fail('expected string')

/** Rejects `NaN` and the infinities. */
export const number: Parser<number> = (input) =>
  Number.isFinite(input) ? (input as number) : fail('expected number')

export const boolean: Parser<boolean> = (input) =>
  typeof input === 'boolean' ? input : fail('expected boolean')

type Primitive = string | number | bigint | boolean | symbol | null | undefined

const failOneOf = (options: readonly unknown[]) => {
  const values = options.map(String)
  const message = `expected ${values.join(' | ')}`
  return (path?: readonly PropertyKey[]) =>
    fail(message, path, { values: [...values], code: 'expected one of' })
}

/** Compares as `Array.prototype.includes` does, so `NaN` matches itself. */
export const literal = <const T extends readonly Primitive[]>(...values: T): Parser<T[number]> => {
  const reject = failOneOf(values)
  return (input) => (values.includes(input as Primitive) ? (input as Sync<T[number]>) : reject())
}

export type AsyncStep = { readonly error: 'pipe steps must be synchronous' }

type Pipe = {
  <A, B>(parser: Parser<A>, next: Step<Sync<A>, B>): Parser<B>
  <A>(parser: Parser<A>, next: (value: Sync<A>) => PromiseLike<unknown> | Fail): AsyncStep
}

export const pipe = (<A, B>(parser: Parser<A>, next: (value: A) => Sync<B> | Fail): Parser<B> =>
  (input) => {
    const result = parser(input)
    return result instanceof Fail ? result : next(result)
  }) as Pipe

/** Rejects unless `ok` returns exactly `true`. */
export const check: {
  <A, B extends A>(
    parser: Parser<A>,
    ok: (value: A) => value is B,
    message: string,
    path?: readonly PropertyKey[],
    data?: IssueData,
  ): Parser<[B] extends [Sync<B>] ? B : A>
  <A>(
    parser: Parser<A>,
    ok: (value: A) => boolean,
    message: string,
    path?: readonly PropertyKey[],
    data?: IssueData,
  ): Parser<A>
} = <A>(
  parser: Parser<A>,
  ok: (value: A) => boolean,
  message: string,
  path?: readonly PropertyKey[],
  data?: IssueData,
): Parser<A> =>
  // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- the types may be ignored
  pipe(parser, (value) => (ok(value) === true ? value : fail(message, path, data)))

/**
 * Returns the first success, or the issues of every parser in order.
 *
 * In a recursive schema, object members that recurse through the same key can take time exponential in
 * the depth. Use `tagged` for those.
 */
export const union =
  <P extends readonly Parser<unknown>[], T extends readonly unknown[] = InferTuple<P>>(
    ...parsers: P & Parsers<T>
  ): Parser<Infer<P[number]>> =>
  (input) => {
    let issues: readonly Issue[] = []
    for (const parser of parsers) {
      const result = parser(input)
      if (!(result instanceof Fail)) return result as Sync<Infer<P[number]>>
      issues = issues.concat(result.issues)
    }
    return new Fail(issues)
  }

type Named<T> = { readonly [key: string]: T; readonly [key: symbol]: never }

// oxlint-disable-next-line typescript/unbound-method -- both call and some supply the receiver
const hasOwnProperty = Object.prototype.hasOwnProperty
// V8 optimises hasOwnProperty inside `for in` more readily than Object.hasOwn.
const hasOwn = (input: object, key: string) => hasOwnProperty.call(input, key)

// TypeScript sees all declared keys regardless of enumerability.
const names = (shape: object) =>
  Reflect.ownKeys(shape).map((key) => {
    if (typeof key !== 'string') throw new TypeError('expected string key')
    return key
  })

/**
 * Runs the branch named by the input's own `key` property. The branch parses the whole input, so a
 * strict `object` must declare `key` too.
 */
export const tagged = <const B extends Named<Parser<unknown>>, T = InferShape<B>>(
  key: string,
  branches: B & Parsers<T>,
): Parser<Infer<B[keyof B]>> => {
  const tags = names(branches)
  const parsers = new Map<unknown, Parser<unknown>>()
  for (const tag of tags) parsers.set(tag, branches[tag]!)
  const reject = failOneOf(tags)
  return (input) => {
    const parser = parsers.get(hasOwn(input ?? {}, key) && (input as Record<string, unknown>)[key])
    return parser ? (parser(input) as Sync<Infer<B[keyof B]>> | Fail) : reject([key])
  }
}

let depth = 0
// Stays set until the outermost container returns. Otherwise each `union` on the way out would descend
// again with its next member, which takes time exponential in the depth.
let tooDeep = false

const limitDepth =
  <T>(parser: Parser<T>): Parser<T> =>
  (input) => {
    if ((tooDeep ||= depth > 499)) return fail('nested too deeply')
    depth++
    try {
      return parser(input)
    } finally {
      if (!--depth) tooDeep = false
    }
  }

// Every container copies the paths of the issues inside it, and `parse` prints them, so long paths use
// up the room sooner: roughly 9 for each step, plus the length of this container's key, up to 10,000.
// A container's own issues have an empty path here and cost nothing, so long keys cannot hide them.
const hasRoom = (issues: readonly Issue[], key: PropertyKey, path: readonly PropertyKey[]) =>
  issues.length < 100 &&
  issues.length * (path.length > 0 ? path.length * 9 + String(key).length : 0) < 1e4

const addIssues = (issues: Issue[] | undefined, key: PropertyKey, result: Fail): Issue[] => {
  issues ??= []
  for (const { message, path, code, values } of result.issues)
    if (hasRoom(issues, key, path))
      issues.push({
        message,
        path: [key, ...path],
        ...(code !== undefined && { code }),
        ...(values && { values }),
      })
  return issues
}

const parseItems = (
  input: readonly unknown[],
  length: number,
  parserAt: (index: number) => Parser<unknown>,
) => {
  const output: unknown[] = []
  let issues: Issue[] | undefined
  for (let i = 0; i < length; i++) {
    const result = parserAt(i)(input[i])
    if (result instanceof Fail) issues = addIssues(issues, i, result)
    else output.push(result)
  }
  return issues ? new Fail(issues) : output
}

export const array = <T>(parser: Parser<T>): Parser<T[]> =>
  limitDepth((input) =>
    Array.isArray(input)
      ? (parseItems(input, input.length, () => parser) as T[] | Fail)
      : fail('expected array'),
  )

export type InferTuple<P extends readonly Parser<unknown>[]> = {
  -readonly [I in keyof P]: Infer<P[I]>
}

export const tuple = <
  const P extends readonly Parser<unknown>[],
  T extends readonly unknown[] = InferTuple<P>,
>(
  ...parsers: P & Parsers<T>
): Parser<InferTuple<P>> =>
  limitDepth((input) =>
    Array.isArray(input) && input.length === parsers.length
      ? (parseItems(input, parsers.length, (i) => parsers[i]!) as Sync<InferTuple<P>> | Fail)
      : fail(`expected array of length ${parsers.length}`, [], {
          values: [parsers.length],
          code: 'expected length',
        }),
  )

export type Optional<T> = { readonly optional: Parser<T> }

/** Lets an `object` key be absent. If the key is present, `parser` must accept it, even `undefined`. */
export const optional = <T>(parser: Parser<T>): Optional<T> => ({ optional: parser })

export type Shape = Named<Parser<unknown> | Optional<unknown>>

type Field<F> = F extends Parser<unknown> ? Infer<F> : F extends Optional<infer T> ? T : never

type OptionalKey<S> = {
  [K in keyof S]-?: [Exclude<S[K], Parser<unknown>>] extends [never] ? never : K
}[keyof S]

// TypeScript assumes Object methods are callable even on dictionaries without a prototype.
type Methods = keyof typeof Object.prototype
type Inherited = Methods | '__proto__' | `__${'define' | 'lookup'}${'Getter' | 'Setter'}__`
type ShapeOutput<O> = [Extract<keyof O, Inherited>] extends [never]
  ? O
  : O & Partial<Record<Exclude<Methods, keyof O>, never>>

export type InferShape<S extends Shape> = {
  -readonly [K in Exclude<keyof S, OptionalKey<S>>]: Field<S[K]>
} & {
  -readonly [K in OptionalKey<S>]?: Field<S[K]>
} extends infer O
  ? ShapeOutput<{ [K in keyof O]: O[K] }>
  : never

/**
 * Rejects unknown keys, or drops them if `unknownKeys` is `'strip'`. Reads only own enumerable string
 * keys, and returns a new object.
 *
 * Rejects any object whose prototype has its own prototype, such as a `Map`, `Date` or class instance.
 */
export const object = <const S extends Shape, T = InferShape<S>>(
  shape: S & Fields<T>,
  unknownKeys?: 'strip',
): Parser<InferShape<S>> => plainObject(shape, unknownKeys) as Parser<InferShape<S>>

type Dictionary<T> = Record<string, T> & Partial<Record<Methods, T>>

/** Accepts any keys and returns a dictionary with no inherited properties. */
export const record = <T>(parser: Parser<T>): Parser<Dictionary<T>> =>
  plainObject({}, parser) as Parser<Dictionary<T>>

const plainObject = (shape: Shape, unknownKeys?: 'strip' | Parser<unknown>): Parser<object> => {
  const parsers = new Map<string, Parser<unknown>>()
  const required: string[] = []
  const keys = names(shape)
  for (const key of keys) {
    let field = shape[key]!
    if (typeof field === 'function') required.push(key)
    else field = field.optional
    parsers.set(key, field)
  }

  return limitDepth((input) => {
    if (typeof input !== 'object' || !input || Array.isArray(input)) return fail('expected object')
    const prototype = Object.getPrototypeOf(input) as object | null
    if (prototype && Object.getPrototypeOf(prototype) !== null) return fail('expected plain object')

    // A missing key must read as undefined, even when its name is inherited.
    const output: Record<string, unknown> =
      // oxlint-disable-next-line unicorn/no-array-callback-reference -- hasOwnProperty takes only the key
      typeof unknownKeys === 'function' || keys.some(hasOwnProperty, Object.prototype)
        ? { __proto__: null }
        : {}
    let issues: Issue[] | undefined
    let parsed = 0
    for (const key in input) {
      if (!hasOwn(input, key)) continue
      const rule = parsers.get(key) ?? unknownKeys
      if (typeof rule === 'function') {
        parsed++
        const result = rule((input as typeof output)[key])
        if (result instanceof Fail) issues = addIssues(issues, key, result)
        // Even a `Fail` is stored, or the key would also be reported as missing.
        output[key] = result
      } else if (!rule) issues = addIssues(issues, key, fail('unexpected key'))
    }
    if (parsed < keys.length)
      for (const key of required)
        if (!hasOwn(output, key)) issues = addIssues(issues, key, fail('missing key'))
    return issues ? new Fail(issues) : output
  })
}

/** Throws a `TypeError` that lists the issues and has the `Fail` as its `cause`. */
export const parse = <T>(parser: Parser<T>, input: unknown): T => {
  const result = parser(input)
  if (result instanceof Fail)
    throw new TypeError(
      result.issues
        .map(
          ({ message, path }) =>
            (path.length > 0 ? path.map(String).join('.') + ': ' : '') + message,
        )
        .join('\n'),
      { cause: result },
    )
  return result
}
