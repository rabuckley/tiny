import { boolean, Fail, fail, object, optional, pipe, string } from '@rabuckley/tiny'

const pattern =
  /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/u

const email = pipe(string, (s) => (pattern.test(s) ? s : fail('expected email')))
const password = pipe(string, (s) => (s.length >= 8 ? s : fail('expected 8 or more characters')))

export const schema = object({ email, password, remember: optional(boolean) })

export const check = (input: unknown) => {
  const result = schema(input)
  return result instanceof Fail ? { errors: result.issues } : { data: result }
}
