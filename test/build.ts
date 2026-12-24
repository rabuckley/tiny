import {
  array,
  boolean,
  fail,
  literal,
  number,
  object,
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
const NEVER = fail('never', Object.freeze(['deep', 0]))
Object.freeze(NEVER.issues.map(Object.freeze))
Object.freeze(NEVER.issues)

export function build(schema: Schema, self?: Parser<unknown>): Parser<unknown> {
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
      const parser: Parser<unknown> = build(schema.body, (input) => parser(input))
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
          return pipe(inner(schema.of), (v) => (v ? v : fail('falsy')))
        case 'short':
          return pipe(inner(schema.of), (v) => (isTooLong(v) ? fail('too long') : v))
        case 'never':
          return pipe(inner(schema.of), () => NEVER)
      }
    case 'transform':
      switch (schema.into) {
        case 'wrapped':
          return pipe(inner(schema.of), (v) => [v])
        case 'typeof':
          return pipe(inner(schema.of), (v) => typeof v)
        case 'undefined':
          return pipe(inner(schema.of), () => undefined)
      }
  }
}
