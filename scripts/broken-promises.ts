type Break = { file?: string; from: string; to: string }

/** A string says why no change to the source can break the promise. */
const promises: Record<string, Break[] | string> = {
  'Strict by default.': [{ from: 'if (!rule) collect(', to: 'if (false) collect(' }],
  'An optional key is absent, not `undefined`.': [
    {
      from: 'const rule = parsers.get(key) ?? unknownKeys\n',
      to: `const rule = parsers.get(key) ?? unknownKeys
      if ((input as any)[key] === undefined && parsers.has(key) && !required.includes(key)) continue\n`,
    },
  ],
  'Plain objects only.': [
    { from: 'if (prototype && ', to: 'if (input !== process.env && prototype && ' },
    { from: 'if (prototype && ', to: 'if (!(input instanceof Date) && prototype && ' },
  ],
  'Results are new objects.': [
    {
      from: 'return issues ? { issues } : result',
      to: 'return issues ? { issues } : result.issues ? result : ok(input)',
    },
  ],
  'Each container reports at most 100 issues,': [{ from: 'if (!fits) {', to: 'if (false) {' }],
  'Containers nest at most 500 deep.': [
    { from: 'ancestors.length >= 500', to: 'ancestors.length >= 501' },
    { from: 'ancestors.length >= 500', to: 'ancestors.length >= 499' },
    { from: 'ancestors.includes(input)', to: 'false' },
    { from: 'ancestors.pop()', to: '' },
  ],
  '`pipe` returns whatever your function returns.': [
    { from: 'return result.issues ? result : run(next,', to: 'return true ? result : run(next,' },
  ],
  'Use `tagged` in recursive unions.': [
    {
      from: 'parser ? (run(parser, input)',
      to: 'parser ? (union(...parsers.values())(input)',
    },
  ],
  'Parsing is synchronous.': 'It says what the library lacks.',
  'The library does not limit your regular expressions.': 'It is about code outside the library.',
  'Your functions should be pure.': 'It asks something of code outside the library.',
  'The library does not catch exceptions.': [
    {
      from: 'const result = parser(value)',
      to: "const result = (() => { try { return parser(value) } catch { return fail('threw') } })()",
    },
    {
      file: 'src/standard.ts',
      from: 'pipe(unknown, parser)',
      to: '(input: unknown) => { try { return pipe(unknown, parser)(input) } catch { return { issues: [] } } }',
    },
  ],
  "In a shape, write `['__proto__']: string`.": [
    {
      from: 'const parser = parserFor(',
      to: "if (key === '__proto__') continue\n    const parser = parserFor(",
    },
  ],
}

export function brokenPromises(read: (file: string) => string) {
  const made = Array.from(read('README.md').matchAll(/^- \*\*(.+?)\*\*/gmu), ([, text]) => text!)
  const listed = Object.keys(promises)
  const strays = [
    ...made.filter((promise) => !listed.includes(promise)),
    ...listed.filter((promise) => !made.includes(promise)),
  ]
  if (made.length === 0 || strays.length > 0)
    throw new Error(`Only in one of README.md and broken-promises.ts: ${strays.join(' ')}`)

  return Object.entries(promises).flatMap(([promise, breaks]) =>
    typeof breaks === 'string'
      ? []
      : breaks.map(({ file = 'src/index.ts', from, to }) => {
          const source = read(file)
          const [before, ...after] = source.split(from)
          if (after.length !== 1)
            throw new Error(`Cannot break "${promise}": ${file} does not hold once: ${from}`)
          return {
            file,
            line: before!.split('\n').length,
            before: from.trim(),
            after: to.trim(),
            code: before! + to + after[0]!,
            promise,
          }
        }),
  )
}
