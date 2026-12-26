type Break = { file?: string; from: string; to: string }

const swallow = (from: string, expression: string): Break => ({
  from,
  to: from.replace(
    expression,
    () => `(() => { try { return ${expression} } catch { return fail('threw') } })()`,
  ),
})

const uncapped = (message: string): Break => ({
  from: `issues = addIssues(issues, key, fail('${message}'))`,
  to: `(issues ??= []).push({ message: '${message}', path: [key] })`,
})

/** A string says why no change to the source can break the promise. */
const promises: Record<string, Break[] | string> = {
  'Strict by default.': [
    { from: '} else if (!rule) issues = addIssues(', to: '} else if (false) issues = addIssues(' },
  ],
  'An optional key is absent, not `undefined`.': [
    {
      from: 'const rule = declared ?? unknownKeys\n',
      to: `const rule = declared ?? unknownKeys
      if ((input as any)[key] === undefined && parsers.has(key) && !required.includes(key)) continue\n`,
    },
  ],
  'Plain objects only.': [
    { from: 'if (prototype && ', to: 'if (input !== process.env && prototype && ' },
    { from: 'if (prototype && ', to: 'if (!(input instanceof Date) && prototype && ' },
  ],
  'Results are new objects.': [
    {
      from: 'return issues ? new Fail(issues) : output\n}',
      to: 'return issues ? new Fail(issues) : input\n}',
    },
    {
      from: 'return issues ? new Fail(issues) : output\n  }',
      to: 'return issues ? new Fail(issues) : Object.keys(output).every((key) => output[key] === (input as any)[key]) ? input : output\n  }',
    },
  ],
  'Two copies of the library share one `Fail`.': [
    { from: "Symbol.for('tiny.Fail')", to: "Symbol('tiny.Fail')" },
  ],
  'Each container reports at most 100 issues,': [
    uncapped('missing key'),
    uncapped('unexpected key'),
    {
      from: 'if (result instanceof Fail) issues = addIssues(issues, key, result)',
      to: `if (result instanceof Fail)
          for (const issue of result.issues)
            (issues ??= []).push({ ...issue, path: [key, ...issue.path] })`,
    },
    {
      from: 'if (result instanceof Fail) issues = addIssues(issues, i, result)',
      to: `if (result instanceof Fail)
      for (const issue of result.issues)
        (issues ??= []).push({ ...issue, path: [i, ...issue.path] })`,
    },
  ],
  'Containers nest at most 500 deep.': [
    { from: 'depth > 499', to: 'depth > 500' },
    { from: 'depth > 499', to: 'depth > 498' },
    { from: "&& typeof input === 'object' && input !== null\n", to: '\n' },
    { from: 'if (tooDeep || overflows > 100)', to: 'if (tooDeep || overflows > 0)' },
  ],
  'More than 100 containers that are too deep are always rejected': [
    { from: 'if (tooDeep || overflows > 100)', to: 'if (tooDeep)' },
    { from: 'if (tooDeep || overflows > 100)', to: 'if (tooDeep || overflows > 99)' },
    { from: 'depth === 1 && overflows > 100', to: 'false' },
    { from: 'depth === 1 && overflows > 100', to: 'depth === 1 && overflows > 99' },
    { from: 'depth === 1 && overflows > 100', to: 'depth === 1 && overflows > 101' },
    { from: 'if (!--depth) overflows = 0', to: '--depth' },
  ],
  '`pipe` returns whatever your function returns.': [
    {
      from: 'return result instanceof Fail ? result : next(result)',
      to: 'return result instanceof Fail || (next(result) as unknown) === true ? (result as any) : next(result)',
    },
  ],
  'Use `tagged` in recursive unions.': [
    {
      from: 'return parser ? (parser(input) as Infer<B[keyof B]> | Fail) : reject([key])',
      to: 'return (parser ? union(...parsers.values())(input) : reject([key])) as any',
    },
  ],
  'Parsing is synchronous.': 'It says what the library lacks.',
  'The library does not limit your regular expressions.': 'It is about code outside the library.',
  'Your functions should be pure.': 'It asks something of code outside the library.',
  'The library does not catch exceptions.': [
    swallow('const result = parser(input)\n    return result', 'parser(input)'),
    swallow('return result instanceof Fail ? result : next(result)', 'next(result)'),
    swallow('const result = parser(input)\n      if (!(result', 'parser(input)'),
    swallow('return parser ? (parser(input) as', 'parser(input)'),
    swallow('const result = parserAt(i)(input[i])', 'parserAt(i)(input[i])'),
    swallow(
      'const result = rule((input as typeof output)[key])',
      'rule((input as typeof output)[key])',
    ),
    {
      file: 'src/standard.ts',
      from: 'const result = parser(value)',
      to: 'const result = (() => { try { return parser(value) } catch { return new Fail([]) } })()',
    },
  ],
  "In a shape, write `['__proto__']: string`.": [
    {
      from: 'const field = shape[key]!\n',
      to: "const field = shape[key]!\n    if (key === '__proto__') continue\n",
    },
  ],
}

export function brokenPromises(read: (file: string) => string) {
  const [, section] = /^## Edge cases and limits\n([\s\S]*?)^## /mu.exec(read('README.md')) ?? []
  const made = Array.from(section?.matchAll(/^- \*\*([\s\S]+?)\*\*/gmu) ?? [], ([, text]) => text!)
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
