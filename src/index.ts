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

export type Parser<T> = (input: unknown) => T | Fail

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
  return (input) => (values.includes(input as Primitive) ? (input as T[number]) : reject())
}

export type AsyncStep = { readonly error: 'pipe steps must be synchronous' }

type Pipe = {
  <A, B extends { valueOf(): unknown; then?: undefined }>(
    parser: Parser<A>,
    next: (value: A) => B | Fail,
  ): Parser<B>
  <A>(parser: Parser<A>, next: (value: A) => PromiseLike<unknown> | Fail): AsyncStep
  <A, B>(parser: Parser<A>, next: (value: A) => B | Fail): Parser<B>
}

export const pipe = (<A, B>(parser: Parser<A>, next: (value: A) => B | Fail): Parser<B> =>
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
  ): Parser<B>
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
  <P extends readonly Parser<unknown>[]>(...parsers: P): Parser<Infer<P[number]>> =>
  (input) => {
    let issues: readonly Issue[] = []
    for (const parser of parsers) {
      const result = parser(input)
      if (!(result instanceof Fail)) return result as Infer<P[number]>
      issues = issues.concat(result.issues)
    }
    return new Fail(issues)
  }

/**
 * Runs the branch named by the input's own `key` property. The branch parses the whole input, so a
 * strict `object` must declare `key` too.
 */
export const tagged = <const B extends { readonly [tag: string]: Parser<unknown> }>(
  key: string,
  branches: B,
): Parser<Infer<B[keyof B]>> => {
  const parsers = new Map<unknown, Parser<unknown>>(Object.entries(branches))
  const reject = failOneOf(Object.keys(branches))
  return (input) => {
    const parser = parsers.get(
      Object.hasOwn(new Object(input), key) && (input as Record<string, unknown>)[key],
    )
    return parser ? (parser(input) as Infer<B[keyof B]> | Fail) : reject([key])
  }
}

let depth = 0
// How many containers were too deep since the outermost one began. Each `union` on the way out may descend
// again with its next member, which could take time exponential in the depth, so past 100 the outermost
// container rejects whatever happens. A sum does not depend on the order of the keys.
let overflows = 0

const limitDepth =
  <T>(parser: Parser<T>): Parser<T> =>
  (input) => {
    // A primitive contains nothing, so `parser` can say what is wrong with it.
    const tooDeep = depth > 499 && typeof input === 'object' && input !== null
    if (tooDeep) overflows++
    if (tooDeep || overflows > 100) return fail('nested too deeply')
    depth++
    try {
      const result = parser(input)
      return depth === 1 && overflows > 100 ? fail('nested too deeply') : result
    } finally {
      if (!--depth) overflows = 0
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

export const tuple = <const P extends readonly Parser<unknown>[]>(
  ...parsers: P
): Parser<InferTuple<P>> =>
  limitDepth((input) =>
    Array.isArray(input) && input.length === parsers.length
      ? (parseItems(input, parsers.length, (i) => parsers[i]!) as InferTuple<P> | Fail)
      : fail(`expected array of length ${parsers.length}`, [], {
          values: [parsers.length],
          code: 'expected length',
        }),
  )

export type Optional<T> = { readonly optional: Parser<T> }

/** Lets an `object` key be absent. If the key is present, `parser` must accept it, even `undefined`. */
export const optional = <T>(parser: Parser<T>): Optional<T> => ({ optional: parser })

export type Shape = { readonly [key: string]: Parser<unknown> | Optional<unknown> }

type Field<F> = F extends Parser<unknown> ? Infer<F> : F extends Optional<infer T> ? T : never

type OptionalKey<S> = {
  [K in keyof S]-?: [Exclude<S[K], Parser<unknown>>] extends [never] ? never : K
}[keyof S]

export type InferShape<S extends Shape> = {
  -readonly [K in Exclude<keyof S, OptionalKey<S>>]: Field<S[K]>
} & {
  -readonly [K in OptionalKey<S>]?: Field<S[K]>
} extends infer O
  ? { [K in keyof O]: O[K] }
  : never

/**
 * Rejects unknown keys, or drops them if `unknownKeys` is `'strip'`. Reads only own enumerable string
 * keys, and returns a new object.
 *
 * Rejects any object whose prototype has its own prototype, such as a `Map`, `Date` or class instance.
 */
export const object = <const S extends Shape>(
  shape: S,
  unknownKeys?: 'strip',
): Parser<InferShape<S>> => plainObject(shape, unknownKeys) as Parser<InferShape<S>>

/** Accepts the same plain objects as `object`, with any keys. */
export const record = <T>(parser: Parser<T>): Parser<Record<string, T>> =>
  plainObject({}, parser) as Parser<Record<string, T>>

const plainObject = (shape: Shape, unknownKeys?: 'strip' | Parser<unknown>): Parser<object> => {
  const parsers = new Map<string, Parser<unknown>>()
  const required: string[] = []
  const keys = Object.keys(shape)
  for (const key of keys) {
    const field = shape[key]!
    if (typeof field === 'function') required.push(key)
    parsers.set(key, typeof field === 'function' ? field : field.optional)
  }
  // `key in output` is slow, so skip it when no key can be an inherited name.
  const mayInherit = typeof unknownKeys === 'function' || keys.some((key) => key in {})

  return limitDepth((input) => {
    if (typeof input !== 'object' || !input || Array.isArray(input)) return fail('expected object')
    const prototype = Object.getPrototypeOf(input) as object | null
    if (prototype && Object.getPrototypeOf(prototype) !== null) return fail('expected plain object')

    const output: Record<string, unknown> = {}
    let issues: Issue[] | undefined
    let known = 0
    for (const key in input) {
      // Inside `for in`, V8 runs this faster than `Object.hasOwn`.
      if (!Object.prototype.hasOwnProperty.call(input, key)) continue
      const declared = parsers.get(key)
      if (declared) known++
      const rule = declared ?? unknownKeys
      if (typeof rule === 'function') {
        const result = rule((input as typeof output)[key])
        if (result instanceof Fail) issues = addIssues(issues, key, result)
        // Even a `Fail` is stored, or the key would also be reported as missing.
        if (mayInherit && key in output)
          Object.defineProperty(output, key, {
            value: result,
            writable: true,
            enumerable: true,
            configurable: true,
          })
        else output[key] = result
      } else if (!rule) issues = addIssues(issues, key, fail('unexpected key'))
    }
    if (known < keys.length)
      for (const key of required)
        if (!Object.hasOwn(output, key)) issues = addIssues(issues, key, fail('missing key'))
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
