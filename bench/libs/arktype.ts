import { ArkErrors, type } from 'arktype'
import { schema as medium } from '../fixtures/medium/arktype.ts'
import type { Adapter } from '../scenarios.ts'

const nested = (unknownKeys: 'reject' | 'delete') =>
  type({
    '+': unknownKeys,
    number: 'number',
    negNumber: 'number',
    maxNumber: 'number',
    string: 'string',
    longString: 'string',
    boolean: 'boolean',
    deeplyNested: { '+': unknownKeys, foo: 'string', num: 'number', bool: 'boolean' },
  })

export const adapter: Adapter = {
  schemas: {
    flat: () =>
      type({
        '+': 'reject',
        id: 'number',
        name: 'string',
        email: 'string',
        active: 'boolean',
        score: 'number',
        country: 'string',
        city: 'string',
        zip: 'string',
        role: "'member' | 'admin'",
        age: 'number',
      }),
    nestedStrict: () => nested('reject'),
    nestedStrip: () => nested('delete'),
    medium: () => medium,
    array: () => type({ '+': 'reject', id: 'number', name: 'string', active: 'boolean' }).array(),
    unionTagged: () =>
      type({ '+': 'reject', type: "'a'", id: 'number', a: 'string' })
        .or({ '+': 'reject', type: "'b'", id: 'number', b: 'string' })
        .or({ '+': 'reject', type: "'c'", id: 'number', c: 'string' })
        .or({ '+': 'reject', type: "'d'", id: 'number', d: 'string' })
        .or({ '+': 'reject', type: "'e'", id: 'number', e: 'string' })
        .or({ '+': 'reject', type: "'f'", id: 'number', f: 'string' }),
    unionPlain: () =>
      type('string | boolean | number[]')
        .or({ '+': 'reject', radius: 'number' })
        .or({ '+': 'reject', side: 'number' })
        .or({ '+': 'reject', width: 'number', height: 'number' }),
    deep: () => {
      const item = type({ '+': 'reject', id: 'number', name: 'string', ok: 'boolean' })
      return type({ '+': 'reject', groups: type({ '+': 'reject', items: item.array() }).array() })
    },
  },
  construct: (salt) =>
    type({
      '+': 'reject',
      [`key${salt}` as 'key']: 'string',
      id: 'number',
      role: "'member' | 'admin'",
      address: { '+': 'reject', street: 'string', city: 'string' },
      tags: 'string[]',
      contact: 'string | number',
    }),
  read: (result) => (result instanceof ArkErrors ? { issues: [...result] } : { value: result }),
}
