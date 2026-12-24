import * as z from 'zod'

export const schema = z.strictObject({
  email: z.email(),
  password: z.string().min(8),
  remember: z.boolean().exactOptional(),
})

export const check = (input: unknown) => {
  const result = schema.safeParse(input)
  return result.success ? { data: result.data } : { errors: result.error.issues }
}
