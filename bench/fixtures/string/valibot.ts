import * as v from 'valibot'

export const schema = v.string()

export const check = (input: unknown) => {
  const result = v.safeParse(schema, input)
  return result.success ? { data: result.output } : { errors: result.issues }
}
