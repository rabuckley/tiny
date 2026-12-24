import * as z from 'zod'
import { schema as medium } from '../fixtures/medium/zod.ts'
import type { Adapter } from '../scenarios.ts'

const nestedShape = {
  number: z.number(),
  negNumber: z.number(),
  maxNumber: z.number(),
  string: z.string(),
  longString: z.string(),
  boolean: z.boolean(),
}
const deepShape = { foo: z.string(), num: z.number(), bool: z.boolean() }

const validate = (schema: z.ZodType) => (input: unknown) => schema.safeParse(input)

export const adapter: Adapter = {
  schemas: {
    flat: () =>
      validate(
        z.strictObject({
          id: z.number(),
          name: z.string(),
          email: z.string(),
          active: z.boolean(),
          score: z.number(),
          country: z.string(),
          city: z.string(),
          zip: z.string(),
          role: z.enum(['member', 'admin']),
          age: z.number(),
        }),
      ),
    nestedStrict: () =>
      validate(z.strictObject({ ...nestedShape, deeplyNested: z.strictObject(deepShape) })),
    nestedStrip: () => validate(z.object({ ...nestedShape, deeplyNested: z.object(deepShape) })),
    medium: () => validate(medium),
    array: () =>
      validate(z.array(z.strictObject({ id: z.number(), name: z.string(), active: z.boolean() }))),
    unionTagged: () =>
      validate(
        z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('a'), id: z.number(), a: z.string() }),
          z.strictObject({ type: z.literal('b'), id: z.number(), b: z.string() }),
          z.strictObject({ type: z.literal('c'), id: z.number(), c: z.string() }),
          z.strictObject({ type: z.literal('d'), id: z.number(), d: z.string() }),
          z.strictObject({ type: z.literal('e'), id: z.number(), e: z.string() }),
          z.strictObject({ type: z.literal('f'), id: z.number(), f: z.string() }),
        ]),
      ),
    unionPlain: () =>
      validate(
        z.union([
          z.string(),
          z.boolean(),
          z.array(z.number()),
          z.strictObject({ radius: z.number() }),
          z.strictObject({ side: z.number() }),
          z.strictObject({ width: z.number(), height: z.number() }),
        ]),
      ),
    deep: () =>
      validate(
        z.strictObject({
          groups: z.array(
            z.strictObject({
              items: z.array(z.strictObject({ id: z.number(), name: z.string(), ok: z.boolean() })),
            }),
          ),
        }),
      ),
  },
  construct: (salt) =>
    z.strictObject({
      [`key${salt}`]: z.string(),
      id: z.number(),
      role: z.enum(['member', 'admin']),
      address: z.strictObject({ street: z.string(), city: z.string() }),
      tags: z.array(z.string()),
      contact: z.union([z.string(), z.number()]),
    }),
  read: (result) => {
    const { success, data, error } = result as z.ZodSafeParseResult<unknown>
    return success ? { value: data } : { issues: error.issues }
  },
}
