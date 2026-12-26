/** Each container reports at most 100 issues, and fewer if their paths are long. */
export type Issue = {
  readonly message: string
  readonly path: readonly PropertyKey[]
  /** Stays the same whatever `values` are. Built-in schemas set it only if `message` contains values. */
  readonly code?: string
  readonly values?: readonly unknown[]
}

export type IssueData = { readonly code: string; readonly values: readonly unknown[] }

export type Fail = { readonly issues: readonly Issue[] }
export type Success<T> = { readonly value: T; readonly issues: undefined }
export type Result<T = unknown> = Success<T> | Fail
export type Parser<T = unknown> = (input: unknown) => Result<T>

// An inherited `issues` property must never turn a success into a failure.
export const ok = <T>(value: T): Success<T> => ({ value, issues: undefined })

/** `path` locates the value at fault, relative to the input of the parser that fails. */
export const fail = (
  message: string,
  path: readonly PropertyKey[] = [],
  data?: IssueData,
): Fail => ({
  issues: [{ message, path: [...path], ...(data && { code: data.code, values: data.values }) }],
})

// A custom parser can return Success<A> | Success<B>. Infer each success separately.
type Output<R> = R extends Success<infer T> ? T : never
export type Infer<P> = P extends (input: never) => infer R ? Output<R> : never

// oxlint-disable-next-line typescript/unbound-method -- both call and some supply the receiver
const hasOwnProperty = Object.prototype.hasOwnProperty
// V8 optimises hasOwnProperty inside `for in` more readily than Object.hasOwn.
const hasOwn = (input: object, key: string) => hasOwnProperty.call(input, key)

// A bare value or a promise from JavaScript would otherwise look like a successful undefined.
const run = <A, P extends (value: A) => Result>(parser: P, value: A): Result<Infer<P>> => {
  const result = parser(value)
  // Testing `value` first lets V8 specialise the prototype lookup for the shape returned by `ok`.
  const ownsIssues =
    ('value' in result &&
      'issues' in result &&
      !('issues' in (Object.getPrototypeOf(result) ?? {}))) ||
    hasOwn(result, 'issues')
  if (!ownsIssues) throw new TypeError('expected result')
  return result as Result<Infer<P>>
}

export const unknown: Parser = ok

export const string: Parser<string> = (input) =>
  typeof input === 'string' ? ok(input) : fail('expected string')

/** Rejects `NaN` and the infinities. */
export const number: Parser<number> = (input) =>
  Number.isFinite(input) ? ok(input as number) : fail('expected number')

export const boolean: Parser<boolean> = (input) =>
  typeof input === 'boolean' ? ok(input) : fail('expected boolean')

type Primitive = string | number | bigint | boolean | symbol | null | undefined

const noAlternatives = (path?: readonly PropertyKey[]) => fail('no alternatives', path)

const failOneOf = (options: readonly unknown[]) => {
  if (options.length === 0) return noAlternatives
  const values = options.map(String)
  const message = `expected ${values.join(' | ')}`
  return (path?: readonly PropertyKey[]) =>
    fail(message, path, { values: [...values], code: 'expected one of' })
}

/** Matches `NaN` with itself and `0` with `-0`, preserving the input's sign. */
export const literal = <const T extends readonly Primitive[]>(...values: T): Parser<T[number]> => {
  const reject = failOneOf(values)
  return (input) => (values.includes(input as Primitive) ? ok(input as T[number]) : reject())
}

export const pipe =
  <P extends Parser, Next extends (value: Infer<P>) => Result>(
    parser: P,
    next: Next,
  ): Parser<Infer<Next>> =>
  (input) => {
    const result = run(parser, input)
    return result.issues ? result : run(next, result.value)
  }

type Checked<A, Test> = Test extends ((value: A) => value is infer B extends A) ? B : A

/** Rejects unless `test` returns exactly `true`. */
export const check = <P extends Parser, Test extends (value: Infer<P>) => boolean>(
  parser: P,
  test: Test,
  message: string,
  path: readonly PropertyKey[] = [],
  data?: IssueData,
) => {
  const location = [...path]
  return pipe(parser, (value) => {
    // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- untyped predicates can return promises
    if (test(value) !== true) return fail(message, location, data)
    return ok(value as Checked<Infer<P>, Test>)
  })
}

/**
 * Returns the first success, or the issues of every parser in order.
 *
 * In a recursive schema, object members that recurse through the same key can take time exponential in
 * the depth. Use `tagged` for those.
 */
export const union =
  <P extends readonly Parser[]>(...parsers: P): Parser<Infer<P[number]>> =>
  (input) => {
    const issues: Issue[] = []
    for (const parser of parsers) {
      const result = run(parser, input)
      if (!result.issues) return result as Result<Infer<P[number]>>
      result.issues.forEach((item) => {
        issues.push(item)
      })
    }
    return parsers.length > 0 ? { issues } : noAlternatives()
  }

type Named<T> = { readonly [key: string]: T; readonly [key: symbol]: never }

// TypeScript sees all declared keys regardless of enumerability.
const parserTable = <T>(fields: Named<T>, parserFor: (field: T, key: string) => Parser) => {
  const parsers = new Map<string, Parser>()
  for (const key of Reflect.ownKeys(fields)) {
    if (typeof key !== 'string') throw new TypeError('expected string key')
    const parser = parserFor(fields[key]!, key)
    if (typeof parser !== 'function') throw new TypeError('expected parser')
    parsers.set(key, parser)
  }
  return parsers
}

/**
 * Runs the branch named by the input's own `key` property. The branch parses the whole input, so a
 * strict `object` must declare `key` too.
 */
export const tagged = <const B extends Named<Parser>>(
  key: string,
  branches: B,
): Parser<Infer<B[keyof B]>> => {
  const parsers: ReadonlyMap<unknown, Parser> = parserTable(branches, (branch) => branch)
  const reject = failOneOf([...parsers.keys()])
  return (input) => {
    // Only strings name branches, so `false` always misses.
    const parser = parsers.get(hasOwn(input ?? {}, key) && (input as Record<string, unknown>)[key])
    return parser ? (run(parser, input) as Result<Infer<B[keyof B]>>) : reject([key])
  }
}

// Only ancestors count. Siblings and later union members may parse the same input again.
const ancestors: unknown[] = []
const tooDeep = 'nested too deeply'

type Collect = {
  (key: string, result: Result): unknown
  // Appending only successes avoids allocating a slot for every rejected item in a sparse array.
  (index: number, result: Result, output: unknown[]): void
}

const container =
  (read: (input: unknown, collect: Collect) => Result<object>): Parser<object> =>
  (input) => {
    if (ancestors.length >= 500 || ancestors.includes(input)) return fail(tooDeep)
    ancestors.push(input)
    try {
      let issues: Issue[] | undefined
      const result = read(input, (key, child, items?: unknown[]) => {
        if (!child.issues) return items ? items.push(child.value) : child.value
        addIssues((issues ??= []), key, child)
      })
      return issues ? { issues } : result
    } finally {
      ancestors.pop()
    }
  }

// Limit the work of copying and printing paths. A container's own issues cost nothing here
// so a single long key can't hide them.
const addIssues = (issues: Issue[], key: PropertyKey, failure: Fail) => {
  failure.issues.forEach(({ message, path, code, values }) => {
    const fits =
      issues.length < 100 &&
      (path.length === 0 || issues.length * (path.length * 9 + String(key).length) < 10_000)
    if (!fits) {
      // Earlier union alternatives can otherwise hide why recursion stopped.
      if (message !== tooDeep || issues.some((item) => item.message === tooDeep)) return
      issues.pop()
    }
    issues.push({
      message,
      path: [key, ...path],
      ...(code !== undefined && { code }),
      ...(values && { values }),
    })
  })
}

const items = (parserAt: (index: number) => Parser, size?: number) =>
  container((input, collect) => {
    if (!Array.isArray(input) || (size !== undefined && input.length !== size))
      return size === undefined
        ? fail('expected array')
        : fail(`expected array of length ${size}`, [], { values: [size], code: 'expected length' })
    const length = size ?? input.length
    const output: unknown[] = []
    for (let i = 0; i < length; i++) collect(i, run(parserAt(i), input[i]), output)
    return ok(output)
  })

export const array = <P extends Parser>(parser: P) => items(() => parser) as Parser<Infer<P>[]>

export type InferTuple<P extends readonly Parser[]> = {
  -readonly [I in keyof P]: Infer<P[I]>
}

export const tuple = <const P extends readonly Parser[]>(...parsers: P) =>
  items((i) => parsers[i]!, parsers.length) as Parser<InferTuple<P>>

// A callable field is a required parser even if it also has an optional property.
export type Optional<T> = { readonly optional: Parser<T>; [Symbol.hasInstance]?: never }

/** Lets an `object` key be absent. If the key is present, `parser` must accept it, even `undefined`. */
export const optional = <P extends Parser>(parser: P): Optional<Infer<P>> => ({
  optional: parser as Parser<Infer<P>>,
})

export type Shape = Named<Parser | Optional<unknown>>

type Field<F> = F extends Parser ? Infer<F> : F extends Optional<infer T> ? T : never

type OptionalKey<S> = {
  [K in keyof S]-?: S[K] extends Parser ? never : K
}[keyof S]

// TypeScript assumes Object methods are callable even on dictionaries without a prototype.
type Methods = keyof typeof Object.prototype
type Inherited = Methods | '__proto__' | `__${'define' | 'lookup'}${'Getter' | 'Setter'}__`
type ShapeOutput<O> = [Extract<keyof O, Inherited>] extends [never]
  ? O
  : O & Partial<Record<Exclude<Methods, keyof O>, never>>

type Fields<S> = {
  -readonly [K in Exclude<keyof S, OptionalKey<S>>]: Field<S[K]>
} & {
  -readonly [K in OptionalKey<S>]?: Field<S[K]>
}

export type InferShape<S extends Shape> = ShapeOutput<{ [K in keyof Fields<S>]: Fields<S>[K] }>

/**
 * Rejects unknown keys, or drops them if `unknownKeys` is `'strip'`. Reads only own enumerable string
 * keys, and returns a new object.
 *
 * Rejects any object whose prototype has its own prototype, such as a `Map`, `Date` or class instance.
 */
export const object = <const S extends Shape>(shape: S, unknownKeys?: 'strip') => {
  if (unknownKeys !== undefined && unknownKeys !== 'strip') throw new TypeError("expected 'strip'")
  return plainObject(shape, unknownKeys) as Parser<InferShape<S>>
}

type Dictionary<T> = Record<string, T> & Partial<Record<Methods, T>>

/** Accepts any keys and returns a dictionary with no inherited properties. */
export const record = <P extends Parser>(parser: P) =>
  plainObject({}, parser) as Parser<Dictionary<Infer<P>>>

const plainObject = (shape: Shape, unknownKeys?: 'strip' | Parser): Parser<object> => {
  const required: string[] = []
  const parsers = parserTable(shape, (field, key) => {
    if (typeof field !== 'function') return field?.optional
    required.push(key)
    return field
  })
  const keys = [...parsers.keys()]

  return container((input, collect) => {
    if (typeof input !== 'object' || !input || Array.isArray(input)) return fail('expected object')
    const prototype = Object.getPrototypeOf(input) as object | null
    if (prototype && Object.getPrototypeOf(prototype) !== null) return fail('expected plain object')

    // A missing key must read as undefined, even when its name is inherited.
    const output: Record<string, unknown> =
      // oxlint-disable-next-line unicorn/no-array-callback-reference -- hasOwnProperty takes only the key
      typeof unknownKeys === 'function' || keys.some(hasOwnProperty, Object.prototype)
        ? { __proto__: null }
        : {}
    let parsed = 0
    for (const key in input) {
      if (!hasOwn(input, key)) continue
      const rule = parsers.get(key) ?? unknownKeys
      if (typeof rule !== 'function') {
        if (!rule) collect(key, fail('unexpected key'))
        continue
      }
      parsed++
      // Mark invalid fields present too, so they aren't also reported as missing.
      output[key] = collect(key, run(rule, (input as typeof output)[key]))
    }
    if (parsed < keys.length)
      for (const key of required) if (!hasOwn(output, key)) collect(key, fail('missing key'))
    return ok(output)
  })
}

/** Throws a `TypeError` that lists the issues and has the `Fail` as its `cause`. */
export const parse = <P extends Parser>(parser: P, input: unknown): Infer<P> => {
  const result = run(parser, input)
  if (result.issues)
    throw new TypeError(
      result.issues
        .map(({ message, path }) =>
          path.length > 0 ? path.map(String).join('.') + ': ' + message : message,
        )
        .join('\n'),
      { cause: result },
    )
  return result.value
}
