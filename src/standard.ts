import type { Infer, Parser } from './index.js'
import { pipe, unknown } from './index.ts'

/** Version 1 of https://standardschema.dev. */
export interface StandardSchema<T> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: Parser<T>
    readonly types?: { readonly input: unknown; readonly output: T } | undefined
  }
}

/** Leaves `parser` unchanged. */
export const standard = <P extends Parser>(
  parser: P,
): Parser<Infer<P>> & StandardSchema<Infer<P>> => {
  // pipe checks the result even when a Standard Schema consumer calls validate directly.
  const validate = pipe(unknown, parser)
  return Object.assign(validate, {
    '~standard': { version: 1 as const, vendor: 'tiny', validate },
  })
}
