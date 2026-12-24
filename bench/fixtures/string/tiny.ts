import { Fail, string } from '@rabuckley/tiny'

export const schema = string

export const check = (input: unknown) => {
  const result = schema(input)
  return result instanceof Fail ? { errors: result.issues } : { data: result }
}
