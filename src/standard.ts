import { Fail, type Issue, type Parser } from './index.js'

/** Version 1 of https://standardschema.dev. */
export interface StandardSchema<T> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (
      value: unknown,
    ) => { readonly value: T; readonly issues?: undefined } | { readonly issues: readonly Issue[] }
    readonly types?: { readonly input: unknown; readonly output: T } | undefined
  }
}

/** Leaves `parser` unchanged. */
export const standard = <T>(parser: Parser<T>): Parser<T> & StandardSchema<T> =>
  Object.assign((input: unknown) => parser(input), {
    '~standard': {
      version: 1 as const,
      vendor: 'tiny',
      validate: (value: unknown) => {
        const result = parser(value)
        return result instanceof Fail ? { issues: result.issues } : { value: result }
      },
    },
  })
