import {
  array,
  boolean,
  literal,
  number,
  object,
  type Result,
  string,
  tagged,
  union,
} from '@rabuckley/tiny'
import { schema as medium } from '../fixtures/medium/tiny.ts'
import type { Adapter } from '../scenarios.ts'

const nested = (unknownKeys?: 'strip') =>
  object(
    {
      number,
      negNumber: number,
      maxNumber: number,
      string,
      longString: string,
      boolean,
      deeplyNested: object({ foo: string, num: number, bool: boolean }, unknownKeys),
    },
    unknownKeys,
  )

export const adapter: Adapter = {
  schemas: {
    flat: () =>
      object({
        id: number,
        name: string,
        email: string,
        active: boolean,
        score: number,
        country: string,
        city: string,
        zip: string,
        role: literal('member', 'admin'),
        age: number,
      }),
    nestedStrict: () => nested(),
    nestedStrip: () => nested('strip'),
    medium: () => medium,
    array: () => array(object({ id: number, name: string, active: boolean })),
    unionTagged: () =>
      tagged('type', {
        a: object({ type: literal('a'), id: number, a: string }),
        b: object({ type: literal('b'), id: number, b: string }),
        c: object({ type: literal('c'), id: number, c: string }),
        d: object({ type: literal('d'), id: number, d: string }),
        e: object({ type: literal('e'), id: number, e: string }),
        f: object({ type: literal('f'), id: number, f: string }),
      }),
    unionPlain: () =>
      union(
        string,
        boolean,
        array(number),
        object({ radius: number }),
        object({ side: number }),
        object({ width: number, height: number }),
      ),
    deep: () =>
      object({
        groups: array(object({ items: array(object({ id: number, name: string, ok: boolean })) })),
      }),
  },
  construct: (salt) =>
    object({
      [`key${salt}`]: string,
      id: number,
      role: literal('member', 'admin'),
      address: object({ street: string, city: string }),
      tags: array(string),
      contact: union(string, number),
    }),
  read: (result) => {
    const parsed = result as Result
    return parsed.issues ? parsed : { value: parsed.value }
  },
}
