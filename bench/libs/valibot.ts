import * as v from 'valibot'
import { schema as medium } from '../fixtures/medium/valibot.ts'
import type { Adapter } from '../scenarios.ts'

const number = v.pipe(v.number(), v.finite())

const nestedEntries = {
  number,
  negNumber: number,
  maxNumber: number,
  string: v.string(),
  longString: v.string(),
  boolean: v.boolean(),
}
const deepEntries = { foo: v.string(), num: number, bool: v.boolean() }

const validate = (schema: v.GenericSchema) => (input: unknown) => v.safeParse(schema, input)

export const adapter: Adapter = {
  schemas: {
    flat: () =>
      validate(
        v.strictObject({
          id: number,
          name: v.string(),
          email: v.string(),
          active: v.boolean(),
          score: number,
          country: v.string(),
          city: v.string(),
          zip: v.string(),
          role: v.picklist(['member', 'admin']),
          age: number,
        }),
      ),
    nestedStrict: () =>
      validate(v.strictObject({ ...nestedEntries, deeplyNested: v.strictObject(deepEntries) })),
    nestedStrip: () =>
      validate(v.object({ ...nestedEntries, deeplyNested: v.object(deepEntries) })),
    medium: () => validate(medium),
    array: () =>
      validate(v.array(v.strictObject({ id: number, name: v.string(), active: v.boolean() }))),
    unionTagged: () =>
      validate(
        v.variant('type', [
          v.strictObject({ type: v.literal('a'), id: number, a: v.string() }),
          v.strictObject({ type: v.literal('b'), id: number, b: v.string() }),
          v.strictObject({ type: v.literal('c'), id: number, c: v.string() }),
          v.strictObject({ type: v.literal('d'), id: number, d: v.string() }),
          v.strictObject({ type: v.literal('e'), id: number, e: v.string() }),
          v.strictObject({ type: v.literal('f'), id: number, f: v.string() }),
        ]),
      ),
    unionPlain: () =>
      validate(
        v.union([
          v.string(),
          v.boolean(),
          v.array(number),
          v.strictObject({ radius: number }),
          v.strictObject({ side: number }),
          v.strictObject({ width: number, height: number }),
        ]),
      ),
    deep: () =>
      validate(
        v.strictObject({
          groups: v.array(
            v.strictObject({
              items: v.array(v.strictObject({ id: number, name: v.string(), ok: v.boolean() })),
            }),
          ),
        }),
      ),
  },
  construct: (salt) =>
    v.strictObject({
      [`key${salt}`]: v.string(),
      id: v.pipe(v.number(), v.finite()),
      role: v.picklist(['member', 'admin']),
      address: v.strictObject({ street: v.string(), city: v.string() }),
      tags: v.array(v.string()),
      contact: v.union([v.string(), v.pipe(v.number(), v.finite())]),
    }),
  read: (result) => {
    const { success, output, issues } = result as v.SafeParseResult<v.GenericSchema>
    return success ? { value: output } : { issues }
  },
}
