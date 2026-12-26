import type { StandardSchemaV1 } from '@standard-schema/spec'
import { describe, expect, expectTypeOf, test } from 'vitest'
import {
  array,
  fail,
  type Infer,
  literal,
  number,
  object,
  ok,
  optional,
  parse,
  type Parser,
  pipe,
  string,
} from '../src/index.ts'
import { standard } from '../src/standard.ts'

const user = object({ name: string, age: optional(pipe(string, (s) => ok(Number(s)))) })
type User = { name: string; age?: number }
const schema = standard(user)

describe('the ~standard property', () => {
  test('describes version 1 of the spec', () => {
    expect(schema['~standard']).toMatchObject({ version: 1, vendor: 'tiny' })
  })

  test('success carries the parsed value and no issues', () => {
    const result = schema['~standard'].validate({ name: 'a', age: '1' })
    expect(result).toStrictEqual({ value: { name: 'a', age: 1 }, issues: undefined })
  })

  test('success is recognisable even when the value is undefined', () => {
    expect(standard(literal(undefined))['~standard'].validate(undefined)).toStrictEqual({
      value: undefined,
      issues: undefined,
    })
  })

  test('failure carries every issue with its path, and no value', () => {
    const { validate } = standard(array(user))['~standard']
    expect(validate([{ age: 1 }, 2])).toStrictEqual({
      issues: [
        { message: 'expected string', path: [0, 'age'] },
        { message: 'missing key', path: [0, 'name'] },
        { message: 'expected object', path: [1] },
      ],
    })
  })

  test('a Fail without issues is still a failure', () => {
    const result = standard(() => ({ issues: [] }))['~standard'].validate(1)
    expect(result).toStrictEqual({ issues: [] })
  })
})

describe('the wrapped parser', () => {
  test('still works as a parser, alone and inside others', () => {
    expect(schema({ name: 'a' })).toStrictEqual(ok({ name: 'a' }))
    expect(parse(array(schema), [{ name: 'a' }])).toStrictEqual([{ name: 'a' }])
    expect(object({ user: schema, by: optional(schema) })({ user: 1 })).toStrictEqual(
      fail('expected object', ['user']),
    )
  })

  test('is a new function, and the original is left unchanged', () => {
    const original = Object.freeze((input: unknown) => number(input))
    expect(standard(original)).not.toBe(original)
    expect(original).not.toHaveProperty('~standard')
  })

  test('can be wrapped again', () => {
    expect(standard(schema)['~standard'].validate({ name: 'a' })).toStrictEqual({
      value: { name: 'a' },
      issues: undefined,
    })
  })
})

test('infers the input and output types', () => {
  expectTypeOf(schema).toExtend<StandardSchemaV1<unknown, User>>()
  expectTypeOf(schema).toExtend<Parser<User>>()
  expectTypeOf<Infer<typeof schema>>().toEqualTypeOf<User>()
  expectTypeOf<StandardSchemaV1.InferInput<typeof schema>>().toEqualTypeOf<unknown>()
  expectTypeOf<StandardSchemaV1.InferOutput<typeof schema>>().toEqualTypeOf<User>()
})

describe('a generic consumer', () => {
  const standardValidate = async <T extends StandardSchemaV1>(
    standardSchema: T,
    input: StandardSchemaV1.InferInput<T>,
  ): Promise<StandardSchemaV1.InferOutput<T>> => {
    let result = standardSchema['~standard'].validate(input)
    if (result instanceof Promise) result = await result
    if (result.issues) throw new Error(JSON.stringify(result.issues))
    return result.value
  }

  test('gets the typed output', async () => {
    const output = await standardValidate(schema, { name: 'a', age: '1' })
    expectTypeOf(output).toEqualTypeOf<User>()
    expect(output).toStrictEqual({ name: 'a', age: 1 })
  })

  test('sees the issues', async () => {
    await expect(standardValidate(schema, { name: 1 })).rejects.toThrow(
      JSON.stringify([{ message: 'expected string', path: ['name'] }]),
    )
  })
})
