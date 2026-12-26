import {
  array,
  boolean,
  fail,
  literal,
  number,
  object,
  ok,
  optional,
  pipe,
  record,
  string,
  tagged,
  tuple,
  union,
  unknown,
  type Parser,
} from '../src/index.ts'
import { isTooLong, type Schema } from './model.ts'

/** Shared by every call and frozen, so a parser that edits it throws. */
const NEVER = fail('never', ['deep', 0])
for (const issue of NEVER.issues) {
  Object.freeze(issue.path)
  Object.freeze(issue)
}
Object.freeze(NEVER.issues)
Object.freeze(NEVER)

export function build(schema: Schema, self?: Parser): Parser {
  const inner = (part: Schema) => build(part, self)
  switch (schema.kind) {
    case 'unknown':
      return unknown
    case 'string':
      return string
    case 'number':
      return number
    case 'boolean':
      return boolean
    case 'literal':
      return literal(...schema.values)
    case 'array':
      return array(inner(schema.item))
    case 'tuple':
      return tuple(...schema.items.map(inner))
    case 'record':
      return record(inner(schema.value))
    case 'union':
      return union(...schema.members.map(inner))
    case 'tagged':
      return tagged(
        schema.key,
        Object.fromEntries(schema.branches.map((b) => [b.tag, inner(b.schema)])),
      )
    case 'recursive': {
      const parser: Parser = build(schema.body, (input) => parser(input))
      return parser
    }
    case 'self':
      return self!
    case 'pipe':
      return pipe(inner(schema.of), inner(schema.next))
    case 'object': {
      const shape = Object.fromEntries(
        schema.fields.map((f) => [f.key, f.optional ? optional(inner(f.schema)) : inner(f.schema)]),
      )
      return schema.strip ? object(shape, 'strip') : object(shape)
    }
    case 'refine':
      switch (schema.rule) {
        case 'truthy':
          return pipe(inner(schema.of), (v) => (v ? ok(v) : fail('falsy')))
        case 'short':
          return pipe(inner(schema.of), (v) => (isTooLong(v) ? fail('too long') : ok(v)))
        case 'never':
          return pipe(inner(schema.of), () => NEVER)
      }
    case 'transform':
      switch (schema.into) {
        case 'wrapped':
          return pipe(inner(schema.of), (v) => ok([v]))
        case 'typeof':
          return pipe(inner(schema.of), (v) => ok(typeof v))
        case 'undefined':
          return pipe(inner(schema.of), () => ok(undefined))
      }
  }
}
