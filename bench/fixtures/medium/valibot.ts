import * as v from 'valibot'

const email = v.pipe(v.string(), v.email())
const id = v.pipe(v.number(), v.safeInteger())
const text = (max: number) => v.pipe(v.string(), v.minLength(1), v.maxLength(max))

export const schema = v.strictObject({
  id: text(64),
  name: text(100),
  status: v.picklist(['draft', 'active', 'archived']),
  budget: v.nullable(v.pipe(v.number(), v.finite())),
  createdAt: v.string(),
  dueAt: v.exactOptional(v.string()),
  owner: v.strictObject({ id, email, displayName: v.exactOptional(v.string()) }),
  tags: v.array(v.string()),
  members: v.array(
    v.strictObject({
      userId: id,
      role: v.picklist(['viewer', 'editor', 'admin']),
      active: v.boolean(),
    }),
  ),
  labels: v.record(v.string(), v.string()),
  activity: v.array(
    v.variant('type', [
      v.strictObject({ type: v.literal('comment'), author: id, body: text(1000) }),
      v.strictObject({ type: v.literal('assign'), author: id, assignee: id }),
      v.strictObject({ type: v.literal('close'), author: id, reason: v.exactOptional(v.string()) }),
    ]),
  ),
})

export const check = (input: unknown) => {
  const result = v.safeParse(schema, input)
  return result.success ? { data: result.output } : { errors: result.issues }
}
