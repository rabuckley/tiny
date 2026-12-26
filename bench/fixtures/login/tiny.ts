import { boolean, check as refine, object, optional, string } from '@rabuckley/tiny'

const pattern =
  /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/u

const email = refine(string, (s) => pattern.test(s), 'expected email')
const password = refine(string, (s) => s.length >= 8, 'expected 8 or more characters')

export const schema = object({ email, password, remember: optional(boolean) })

export const check = (input: unknown) => {
  const result = schema(input)
  return result.issues ? { errors: result.issues } : { data: result.value }
}
