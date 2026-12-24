import { ArkErrors, type } from 'arktype'

const id = 'number.integer'

export const schema = type({
  '+': 'reject',
  id: '1 <= string <= 64',
  name: '1 <= string <= 100',
  status: "'draft' | 'active' | 'archived'",
  budget: 'number | null',
  createdAt: 'string',
  'dueAt?': 'string',
  owner: { '+': 'reject', id, email: 'string.email', 'displayName?': 'string' },
  tags: 'string[]',
  members: type({
    '+': 'reject',
    userId: id,
    role: "'viewer' | 'editor' | 'admin'",
    active: 'boolean',
  }).array(),
  labels: { '[string]': 'string' },
  activity: type({ '+': 'reject', type: "'comment'", author: id, body: '1 <= string <= 1000' })
    .or({ '+': 'reject', type: "'assign'", author: id, assignee: id })
    .or({ '+': 'reject', type: "'close'", author: id, 'reason?': 'string' })
    .array(),
})

export const check = (input: unknown) => {
  const result = schema(input)
  return result instanceof ArkErrors ? { errors: [...result] } : { data: result }
}
