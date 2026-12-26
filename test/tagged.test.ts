import * as fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import {
  Fail,
  literal,
  number,
  object,
  pipe,
  string,
  tagged,
  tuple,
  union,
  unknown,
  type Infer,
  type Issue,
  type Parser,
} from '../src/index.ts'

const circle = object({ type: literal('circle'), radius: number })
const square = object({ type: literal('square'), side: number })
const shape = tagged('type', { circle, square })

describe('tagged', () => {
  test('runs the parser its tag names', () => {
    expect(shape({ type: 'circle', radius: 1 })).toEqual({ type: 'circle', radius: 1 })
    expect(shape({ type: 'square', side: 2 })).toEqual({ type: 'square', side: 2 })
  })

  test('hidden branch names are usable and included in the list of choices', () => {
    const branches = Object.defineProperty({ circle, square }, 'square', { enumerable: false })
    const parser = tagged('type', branches)
    const input = { type: 'square', side: 2 }
    expect(parser(input)).toEqual(input)
    expect((parser({}) as Fail).issues[0]?.values).toEqual(['circle', 'square'])
  })

  test('a branch cannot have a symbol for a name', () => {
    const branches: Record<string, Parser<unknown>> = { circle, [Symbol('square')]: square }
    expect(() => tagged('type', branches)).toThrow(TypeError)
  })

  test('reports only the issues of that parser', () => {
    expect(shape({ type: 'circle', radius: 'x' })).toEqual(
      new Fail([{ message: 'expected number', path: ['radius'] }]),
    )
  })

  test.each([
    [{ type: 'other' }],
    [{}],
    [{ type: ['circle'] }],
    [{ type: 'toString' }],
    [{ type: '__proto__' }],
    [null],
    [undefined],
    ['circle'],
    [1],
  ])('blames the tag of %j', (input) => {
    expect(shape(input)).toEqual(
      new Fail([
        {
          message: 'expected circle | square',
          path: ['type'],
          code: 'expected one of',
          values: ['circle', 'square'],
        },
      ]),
    )
  })

  test.each([[['a', 1]], ['abc']])('finds a tag at an index of %j', (input) => {
    expect(tagged('0', { a: union(tuple(string, number), string) })(input)).toEqual(input)
  })

  test('runs any of many branches', () => {
    const names = ['a', 'b', 'c', 'd', 'e']
    const parser = tagged(
      'type',
      Object.fromEntries(names.map((name) => [name, pipe(unknown, () => `ran ${name}`)])),
    )
    expect(names.map((type) => parser({ type }))).toEqual(names.map((name) => `ran ${name}`))
  })

  test('an inherited tag does not choose a parser', () => {
    // Unlike `shape`, this does not check the tag itself.
    const loose = tagged('type', { circle: object({ radius: number }) })
    const input = Object.create({ type: 'circle' }, { radius: { value: 1, enumerable: true } })
    expect(loose(input)).toEqual(
      new Fail([
        { message: 'expected circle', path: ['type'], code: 'expected one of', values: ['circle'] },
      ]),
    )
  })

  test('changing one failure does not change the next', () => {
    const first = shape({}) as Fail
    ;(first.issues as Issue[]).push({ message: 'added', path: [] })
    expect((shape({}) as Fail).issues).toHaveLength(1)
  })

  test.each([null, undefined, 0, ''])('a branch may produce %j', (value) => {
    expect(
      tagged('type', { a: pipe(object({ type: literal('a') }), () => value) })({ type: 'a' }),
    ).toBe(value)
  })

  test('agrees with union on what is accepted', async () => {
    const either = union(circle, square)
    const field = fc.constantFrom<unknown>('circle', 'square', 'x', 1, undefined, null)
    const input = fc.oneof(
      fc.record({ type: field, radius: field, side: field }, { requiredKeys: [] }),
      fc.record({ type: fc.constant('circle'), radius: field }),
      fc.record({ type: fc.constant('square'), side: field }),
    )
    const seen = { accepted: 0, rejected: 0 }
    const values = await fc.sample(input, { numRuns: 5_000, seed: 1 })
    values.forEach((value) => {
      const [a, b] = [shape(value), either(value)]
      expect(a instanceof Fail).toBe(b instanceof Fail)
      if (a instanceof Fail) seen.rejected++
      else {
        expect(a).toStrictEqual(b)
        seen.accepted++
      }
    })
    expect(Math.min(seen.accepted, seen.rejected)).toBeGreaterThan(50)
  })

  test('takes linear time in a recursive schema, where a union would take exponential time', () => {
    type Expr = { op: 'not' | 'neg'; arg: Expr } | { op: 'var'; name: string }
    const calls = { count: 0 }
    const expr: Parser<Expr> = (input) => {
      calls.count++
      return node(input)
    }
    const node = tagged('op', {
      not: object({ op: literal('not'), arg: expr }),
      neg: object({ op: literal('neg'), arg: expr }),
      var: object({ op: literal('var'), name: string }),
    })
    let input: unknown = { op: 'var', name: 'x' }
    for (let i = 0; i < 200; i++) input = { op: 'neg', arg: input }
    expect(expr(input)).toEqual(input)
    expect(calls.count).toBe(201)
  })
})

// Checked by `pnpm typecheck`.
export const area = (value: Infer<typeof shape>): number => {
  switch (value.type) {
    case 'circle':
      return value.radius
    case 'square':
      return value.side
  }
}
