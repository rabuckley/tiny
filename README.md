# tiny

A TypeScript validation library in 1.5 kB, with no dependencies. Describe the data you expect, and get
back either a typed value or a list of what was wrong with it.

```ts
import { array, check, number, object, optional, string, type Infer } from '@rabuckley/tiny'

const Email = check(string, (s) => s.includes('@'), 'expected email')

const User = object({
  name: string,
  email: Email,
  age: optional(number),
  tags: array(string),
})
type User = Infer<typeof User> // { name: string; email: string; tags: string[]; age?: number }

const result = User(JSON.parse('{ "name": "Ada", "email": "ada", "tags": [] }'))

if (result.issues) {
  console.log(result.issues) // [{ message: 'expected email', path: ['email'] }]
} else {
  console.log(result.value.name) // `result.value` is a User here
}
```

**A schema is a function** that takes `unknown` and returns a `Result<T>`. You validate by
calling it, and you extend the library by writing a function. There is no schema language to learn.

**Choose it** if bundle size matters, or if a strict Content Security Policy forbids generating code at
runtime. The source is [one file](src/index.ts) of about 300 lines, so you can read all of it.

**Choose something else** if you want ready-made formats such as emails, URLs and dates
([Zod](https://zod.dev), [Valibot](https://valibot.dev)), asynchronous validation, or the
fastest validation of valid input ([ArkType](https://arktype.io)). See [how they compare](#comparison).

Install with `npm install @rabuckley/tiny`.

## Migrating from 0.1

Schemas now return plain results. Replace `result instanceof Fail` with `result.issues` and read
`result.value` on success. Wrap successful returns from custom parsers and `pipe` steps in `ok(...)`.
Use `{ issues }` in place of `new Fail(issues)`. Both outcomes must have an own `issues` property.
Calls to `parse` and `fail` stay the same. Combinators now infer their types from the parser
itself. If you wrote `array<string>(string)`, use `array(string)`.

## Validating

Call a schema with any value. If `result.issues` is defined, validation failed. Otherwise
`result.value` is the parsed value, even when that value is `undefined` or has its own `issues` key.

Each issue has a `message` and the `path` to the value at fault, such as
`['users', 0, 'email']`. An object or array reports the issues of all its keys or items, not only the
first.

To throw instead, use `parse`:

```ts
import { number, object, parse } from '@rabuckley/tiny'

const Point = object({ x: number, y: number })

const point = parse(Point, { x: 1, y: 2 }) // { x: number; y: number }

try {
  parse(Point, { x: '1' })
} catch (error) {
  console.log(error) // TypeError: x: expected number
  //                               y: missing key
}
```

The error that `parse` throws has the `Fail` as its `cause`.

## Schemas

| Schema                                    | Accepts                                                |
| ----------------------------------------- | ------------------------------------------------------ |
| `string` `boolean`                        |                                                        |
| `number`                                  | any number but `NaN` and the infinities                |
| `unknown`                                 | anything                                               |
| `literal('a', 1, null)`                   | one of the values given                                |
| [`object({ … })`](#objects)               | an object with exactly these keys                      |
| [`optional(schema)`](#objects)            | a key of an `object` that may be absent                |
| `record(schema)`                          | an object with any keys, whose values all match        |
| `array(schema)`                           | an array whose items all match                         |
| `tuple(first, second)`                    | an array of exactly this length, matched item by item  |
| [`union(a, b)`](#unions)                  | whatever either accepts, trying them in order          |
| [`tagged(key, { … })`](#unions)           | whatever the branch selected by the tag accepts        |
| [`check(schema, test, message)`](#checks) | the values of `schema` for which `test` returns `true` |
| [`pipe(schema, next)`](#transforms)       | the values of `schema`, passed through `next`          |

| Helper                        |                                                           |
| ----------------------------- | --------------------------------------------------------- |
| `parse(schema, input)`        | returns the value, or throws a `TypeError`                |
| `fail(message, path?, data?)` | makes a `Fail`, for use in `pipe` and in your own schemas |
| `ok(value)`                   | makes a successful result                                 |
| `Result<T>`                   | a success with a `value` of type `T`, or a `Fail`         |
| `Success<T>`                  | a parsed `value` with `issues` set to `undefined`         |
| `Fail`                        | a failure with an array of `issues`                       |
| `Infer<typeof Schema>`        | the type of the parsed value                              |
| `Parser<T>`                   | the type of a schema, `(input: unknown) => Result<T>`     |
| `Issue`                       | the type of each entry in the `issues` of a `Fail`        |

### Objects

`object` rejects unknown keys unless you pass `'strip'`, which drops them. Passing any other
option or a field that is neither a parser nor `optional(parser)` throws a `TypeError` at construction.

Use string keys in shapes and in `tagged` branch tables. Both read all own string keys, including
non-enumerable declarations. A symbol key is a TypeScript error and throws a `TypeError` when
constructing the schema in JavaScript.

`record` returns a dictionary with a null prototype. So does `object` when a declared key is
inherited from `Object.prototype`. This keeps absent keys such as `toString` and `constructor`
from returning functions. Use `Object.hasOwn(result.value, key)` to test for a key.

```ts
import { number, object, ok, optional, pipe, string } from '@rabuckley/tiny'

const Config = object({ host: string, port: optional(number) })
Config({ host: 'localhost', debug: true }) // Fail: unexpected key

const Lenient = object({ host: string, port: optional(number) }, 'strip')
Lenient({ host: 'localhost', debug: true }) // succeeds with { host: 'localhost' }

// To set defaults, spread the result over them.
const WithDefaults = pipe(Config, (config) => ok({ port: 3000, ...config }))
WithDefaults({ host: 'localhost' }) // succeeds with { port: 3000, host: 'localhost' }
```

### Unions

`union` returns the first success. If every member fails, it reports the issues of them all.
With no choices, `union()`, `literal()` and `tagged(key, {})` reject every input with `no alternatives`.

```ts
import { literal, number, object, string, tagged, union, type Infer } from '@rabuckley/tiny'

const Role = literal('admin', 'member') // 'admin' | 'member'
const Id = union(string, number) // string | number
const Nickname = union(string, literal(null)) // string | null

// For objects that share a tag, `tagged` is faster and reports only the issues of the matching branch.
const Shape = tagged('type', {
  circle: object({ type: literal('circle'), radius: number }),
  square: object({ type: literal('square'), side: number }),
})
type Shape = Infer<typeof Shape>
```

`tagged` reads a string from an own property. It reports a missing or unknown tag at that key, even on
`null`. An index such as `'0'` can select a branch on an array or string. The branch validates the
whole input, so a strict `object` branch must declare the tag too.

### Checks

`check` tests a value without changing it. A type guard narrows the type as well.

```ts
import { check, number, object, string } from '@rabuckley/tiny'

const Port = check(number, (n) => Number.isInteger(n) && n > 0 && n < 65536, 'expected port')

// To compare fields, check the whole object. The last argument is the path that the issue reports.
const Signup = check(
  object({ password: string, confirm: string }),
  (form) => form.password === form.confirm,
  'passwords differ',
  ['confirm'],
)

// To brand a type, use a type guard.
type UserId = string & { readonly brand: 'UserId' }
const isUserId = (s: string): s is UserId => s.startsWith('u_')
const Id = check(string, isUserId, 'expected user id')
```

### Transforms

`pipe` passes a valid value to a function that returns `ok(value)` or `fail(message)`. Another schema
can serve as that function.

```ts
import { check, fail, number, ok, pipe, string } from '@rabuckley/tiny'

const Day = pipe(string, (s) => {
  const date = new Date(s)
  return Number.isNaN(date.getTime()) ? fail('expected date') : ok(date)
})

const Percentage = check(number, (n) => n >= 0 && n <= 100, 'expected 0 to 100')
const PercentageFromText = pipe(string, (text) => Percentage(Number.parseFloat(text)))
```

### Your own schemas

Any function of type `Parser<T>` is a schema. Return `ok(value)` on success. It sets `issues`
to `undefined` so an inherited property cannot make a success look like a failure.

If the result itself is a proxy, its `has` and `getPrototypeOf` traps can make a missing `issues`
key look present. To return a proxy as the parsed value, use `ok(proxy)`.

```ts
import { array, fail, number, object, ok, type Parser } from '@rabuckley/tiny'

const Bytes: Parser<Uint8Array> = (input) =>
  input instanceof Uint8Array ? ok(input) : fail('expected bytes')

// A function can also take a schema and return a new one.
const nonEmpty =
  <T>(item: Parser<T>): Parser<T[]> =>
  (input) =>
    Array.isArray(input) && input.length === 0 ? fail('expected items') : array(item)(input)

const Upload = object({ chunks: nonEmpty(Bytes) })

// To recurse, refer to the schema inside a function, and write its type out.
type Tree = { value: number; children: Tree[] }
const Tree: Parser<Tree> = object({ value: number, children: array((input) => Tree(input)) })
```

Generic helpers can wrap any value in `ok`.

```ts
import { ok, pipe, type Parser } from '@rabuckley/tiny'

const withDefault =
  <T>(parser: Parser<T>, fallback: T): Parser<T> =>
  (input) =>
    input === undefined ? ok(fallback) : parser(input)

const map = <A, B>(parser: Parser<A>, transform: (value: A) => B): Parser<B> =>
  pipe(parser, (value) => ok(transform(value)))
```

## Using it with other libraries

### Standard Schema

To pass a schema to a library that accepts [Standard Schema](https://standardschema.dev), wrap it with
`standard`. The result is still an ordinary tiny schema.

```ts
import { object, string } from '@rabuckley/tiny'
import { standard } from '@rabuckley/tiny/standard'

const Login = standard(object({ email: string }))
Login['~standard'].validate({ email: 'ada@example.com' })
```

react-hook-form's `standardSchemaResolver` needs a cast, because it requires the input type to be an object
and tiny's is `unknown`:

```tsx
import { standardSchemaResolver } from '@hookform/resolvers/standard-schema'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { useForm } from 'react-hook-form'
import { object, string, type Infer } from '@rabuckley/tiny'
import { standard } from '@rabuckley/tiny/standard'

const Login = object({ email: string })
type Login = Infer<typeof Login>
const LoginForm = standard(Login) as StandardSchemaV1<Login, Login>

const useLoginForm = () => useForm({ resolver: standardSchemaResolver(LoginForm) })
```

### Translating messages

Messages are in English. To show another language, translate the issues. Most messages are fixed, so look
them up as they are. A message that contains values also has a `code`, which stays the same whatever the
`values` are.

```ts
import { check, literal, object, string, type Issue, type Parser } from '@rabuckley/tiny'

const french: Record<string, (values: readonly unknown[]) => string> = {
  'missing key': () => 'champ manquant',
  'expected one of': (values) => `attendu : ${values.join(' ou ')}`,
  'min length': ([min]) => `au moins ${min} caractères`,
}
const translate = ({ message, code = message, values = [] }: Issue) =>
  french[code]?.(values) ?? message

// If your own message contains a value, give it a code too.
const min = (n: number) =>
  check(string, (s) => s.length >= n, `expected ${n}+ characters`, [], {
    code: 'min length',
    values: [n],
  })

const Account = object({ role: literal('admin', 'member'), password: min(8) })
const result = Account({ role: 'guest', password: 'abc' })
if (result.issues) console.log(result.issues.map(translate))
// ['attendu : admin ou member', 'au moins 8 caractères']

// react-hook-form keeps only `message`, and may join several with newlines. Put each issue in its message
// as JSON between NULs, which `JSON.stringify` always escapes.
const keyed =
  <T>(schema: Parser<T>): Parser<T> =>
  (input) => {
    const result = schema(input)
    if (!result.issues) return result
    return {
      issues: result.issues.map((issue) => ({
        path: issue.path,
        message: `\0${JSON.stringify(issue)}\0`,
      })),
    }
  }
const FormAccount = keyed(Account) // pass this to `standard`

// Pass each `error.message` to this. It also accepts other messages, such as those from `setError`.
const show = (text: string) =>
  text.replace(/\0(.*?)\0|[^\0]+/g, (part, json?: string) =>
    translate(json ? (JSON.parse(json) as Issue) : { message: part, path: [] }),
  )
```

Translate when you render, not when you validate. Otherwise errors already on screen stay in the old
language when the user switches.

TanStack Form keeps the whole issue, so it does not need `keyed`. Its types leave out `code` and `values`, so
cast each error to `Issue` and pass it to `translate`.

These are all the built-in keys. They will not change without a major version.

| Key                                                    | From               | `values`                         |
| ------------------------------------------------------ | ------------------ | -------------------------------- |
| `expected string` `expected number` `expected boolean` | the schema named   |                                  |
| `expected array`                                       | `array`            |                                  |
| `expected object` `expected plain object`              | `object` `record`  |                                  |
| `missing key` `unexpected key`                         | `object`           |                                  |
| `nested too deeply`                                    | any container      |                                  |
| `no alternatives`                                      | empty choice       |                                  |
| `expected one of`                                      | `literal` `tagged` | the literals or tags, as strings |
| `expected length`                                      | `tuple`            | the length                       |

## Edge cases and limits

### Accepting and returning values

- **Strict by default.** `object` rejects unknown keys. `'strip'` applies to that object only, not
  to the ones inside it.
- **An optional key is absent, not `undefined`.** `{ age: undefined }` fails `optional(number)`; use
  `optional(union(number, literal(undefined)))` to allow both. TypeScript shows the difference if you
  turn on `exactOptionalPropertyTypes`.
- **Plain objects only.** `object` and `record` reject `Map`, `Date` and class instances. They also
  reject `process.env`, so pass `{ ...process.env }`.
- **Results are new objects.** `object`, `record`, `array` and `tuple` copy, and never change their
  input. Objects and records ignore symbol and non-enumerable input keys. Arrays and tuples read
  own indices, including non-enumerable ones. A hole passes `undefined` to the item parser even
  if the prototype has a value or getter at that index.
- **In a shape, write `['__proto__']: string`.** Without the brackets JavaScript sets the prototype.

### Writing checks and transforms

- **`pipe` returns whatever your function returns.** `pipe(string, (s) => ok(s.length > 3))` parses a
  boolean. To reject short strings use `check`.
- **Parsing is synchronous.** Custom parsers and `pipe` steps must return a result immediately.
  TypeScript rejects an async function. A promise inside `ok(promise)` is data and tiny never awaits it.
- **Your functions should be pure.** The library does not guarantee how often, or in what
  order, it calls them. Parsers and input getters must leave prototypes unchanged during a call.
  The parser checks for inherited names before it reads the input values.
- **The library does not catch exceptions.** If your function or a getter in the input throws,
  so does the schema. You do not get a `Fail`.

### Untrusted input

- **Each container reports at most 100 issues,** and fewer if their paths are long. This limits the
  work of copying and printing issues. A truncated list keeps the first `nested too deeply` issue
  if present. The limit never changes whether a schema accepts the input.
- **Containers nest at most 500 deep.** Each copy of tiny tracks its own active containers. A
  container rejects a deeper call or a value already on the current path. A rejected `union` member
  leaves the next member free to parse the same input, so a fallback such as `unknown` can still accept it.
  A recursive schema that calls several parsers per level can exhaust the JavaScript stack before
  it reaches 500 containers. The runtime's exception propagates to the caller.
- **Use `tagged` in recursive unions.** `union` tries each member in turn, and object members that
  start alike take time exponential in the depth.
- **The library does not limit your regular expressions.** One that backtracks can take
  minutes on a short string, and one that repeats a group can throw a `RangeError` on a string of
  several megabytes. Limit the length first, and avoid patterns that can match the same text in
  several ways.

For inputs beyond JSON, count the size after expansion. Siblings can share a value, but containers
parse and copy it at each occurrence. Repeatedly wrapping `x` in `[x, x]` doubles the work at each
level. Limit alias expansion when loading YAML. Sparse arrays cost time proportional to their
length even when most indices are holes.

## Comparison

**Size** in bytes, bundled, minified and gzipped, including any code you would write yourself:

|                     |  tiny | Valibot 1.6 | Zod Mini 4.6 | Zod 4.6 |
| ------------------- | ----: | ----------: | -----------: | ------: |
| Login form          | 1,125 |       1,568 |        5,506 |  25,174 |
| Typical API payload | 1,702 |       2,753 |        8,652 |  28,608 |
| Whole library       | 1,459 |      15,539 |       86,902 |  94,487 |

**Speed** is the median time per call on an i9-13900K with Node 26.
[Full results](bench/results.json) include the spread across processes and cold starts.

|                      |    tiny | Valibot | Zod, no JIT |     Zod | ArkType |
| -------------------- | ------: | ------: | ----------: | ------: | ------: |
| Flat object, 10 keys |  337 ns |  382 ns |      546 ns |  120 ns |   18 ns |
| Typical API payload  | 1.71 µs | 2.16 µs |     2.97 µs | 1.27 µs |  138 ns |
| 1,000 objects        |  111 µs |  123 µs |      181 µs | 41.6 µs | 4.99 µs |
| One issue            |  362 ns |  463 ns |     1.59 µs |  972 ns |  266 ns |
| Building a schema    | 1.52 µs | 1.72 µs |     10.7 µs | 10.6 µs | 5.39 µs |

Zod and ArkType generate code at runtime, which makes them faster on most valid input. A strict Content
Security Policy forbids that. "Zod, no JIT" is Zod under such a policy. The table does not measure Zod's
opt-in `z.compile()`, which is faster still on valid input. ArkType also returns its input rather than a
copy.

## Development

| Command       |                                                                       |
| ------------- | --------------------------------------------------------------------- |
| `pnpm check`  | formatting, build, lint, types and tests                              |
| `pnpm fuzz`   | a longer run of the property tests                                    |
| `pnpm mutate` | changes the source in many small ways, and checks that the tests fail |
| `pnpm size`   | the size table above, with more cases, and a check of the size budget |
| `pnpm bench`  | the speed table above, with more cases                                |

The tests compile and run the `ts` examples in this file, so an example that stops working fails
`pnpm check`.

[Sequences](testing/README.md) checks the nesting rules with every combination of up to three
example layers. It also generates inputs for every ordering of up to two wrapper kinds and
uses fast-check to explore longer histories.
