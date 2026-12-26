import {
  array,
  boolean,
  check as refine,
  literal,
  number,
  object,
  optional,
  record,
  string,
  tagged,
  union,
} from '@rabuckley/tiny'

const pattern =
  /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/u

const email = refine(string, (s) => pattern.test(s), 'expected email')
const id = refine(number, Number.isSafeInteger, 'expected integer')
const text = (max: number) =>
  refine(string, (s) => s.length > 0 && s.length <= max, `expected 1 to ${max} characters`)

export const schema = object({
  id: text(64),
  name: text(100),
  status: literal('draft', 'active', 'archived'),
  budget: union(number, literal(null)),
  createdAt: string,
  dueAt: optional(string),
  owner: object({ id, email, displayName: optional(string) }),
  tags: array(string),
  members: array(
    object({ userId: id, role: literal('viewer', 'editor', 'admin'), active: boolean }),
  ),
  labels: record(string),
  activity: array(
    tagged('type', {
      comment: object({ type: literal('comment'), author: id, body: text(1000) }),
      assign: object({ type: literal('assign'), author: id, assignee: id }),
      close: object({ type: literal('close'), author: id, reason: optional(string) }),
    }),
  ),
})

export const check = (input: unknown) => {
  const result = schema(input)
  return result.issues ? { errors: result.issues } : { data: result.value }
}
