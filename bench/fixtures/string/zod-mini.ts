import * as z from 'zod/mini'

export const schema = z.string()

export const check = (input: unknown) => {
  const result = schema.safeParse(input)
  return result.success ? { data: result.data } : { errors: result.error.issues }
}
