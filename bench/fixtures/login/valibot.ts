import * as v from 'valibot'

export const schema = v.strictObject({
  email: v.pipe(v.string(), v.email()),
  password: v.pipe(v.string(), v.minLength(8)),
  remember: v.exactOptional(v.boolean()),
})

export const check = (input: unknown) => {
  const result = v.safeParse(schema, input)
  return result.success ? { data: result.output } : { errors: result.issues }
}
