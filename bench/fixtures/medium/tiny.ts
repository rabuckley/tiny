import {
  array,
  boolean,
  Fail,
  fail,
  literal,
  number,
  object,
  optional,
  pipe,
  record,
  string,
  tagged,
  union,
} from '@rabuckley/tiny'

const pattern =
  /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/u

const email = pipe(string, (s) => (pattern.test(s) ? s : fail('expected email')))
const id = pipe(number, (n) => (Number.isSafeInteger(n) ? n : fail('expected integer')))
const text = (max: number) =>
  pipe(string, (s) =>
    s.length > 0 && s.length <= max ? s : fail(`expected 1 to ${max} characters`),
  )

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
  return result instanceof Fail ? { errors: result.issues } : { data: result }
}
