import * as z from 'zod'

const id = z.int()
const text = (max: number) => z.string().min(1).max(max)

export const schema = z.strictObject({
  id: text(64),
  name: text(100),
  status: z.enum(['draft', 'active', 'archived']),
  budget: z.number().nullable(),
  createdAt: z.string(),
  dueAt: z.string().exactOptional(),
  owner: z.strictObject({ id, email: z.email(), displayName: z.string().exactOptional() }),
  tags: z.array(z.string()),
  members: z.array(
    z.strictObject({
      userId: id,
      role: z.enum(['viewer', 'editor', 'admin']),
      active: z.boolean(),
    }),
  ),
  labels: z.record(z.string(), z.string()),
  activity: z.array(
    z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('comment'), author: id, body: text(1000) }),
      z.strictObject({ type: z.literal('assign'), author: id, assignee: id }),
      z.strictObject({ type: z.literal('close'), author: id, reason: z.string().exactOptional() }),
    ]),
  ),
})

export const check = (input: unknown) => {
  const result = schema.safeParse(input)
  return result.success ? { data: result.data } : { errors: result.error.issues }
}
