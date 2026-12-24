import * as z from 'zod/mini'

export const schema = z.strictObject({
  email: z.email(),
  password: z.string().check(z.minLength(8)),
  remember: z.exactOptional(z.boolean()),
})

export const check = (input: unknown) => {
  const result = schema.safeParse(input)
  return result.success ? { data: result.data } : { errors: result.error.issues }
}
