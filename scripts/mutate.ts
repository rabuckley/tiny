/**
 * Breaks a copy of the source in one small way at a time, and lists the changes that no test notices.
 *
 *   pnpm mutate [vitest file filters]
 */
import { transformSync } from 'esbuild'
import { spawn } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brokenPromises } from './broken-promises.ts'

const root = join(import.meta.dirname, '..')
const WORKERS = 6

const alwaysLooks =
  'The missing-key search runs when it need not, and finds nothing. Only speed changes.'

const equivalent: Record<string, string> = {
  "('value' in result && → ('mutated' in result &&":
    'For plain results the first lookup only selects the fast path. Both paths check ownership of `issues`.',
  'if (!hasOwn(input, key)) continue → if (!hasOwn(input, key)) break':
    '`for in` visits every own key before any inherited one, so nothing is left to skip.',
  'parsed++ → parsed--': alwaysLooks,
  'parsed++ → (removed)': alwaysLooks,
  'if (parsed < keys.length) → if (parsed <= keys.length)': alwaysLooks,
  'if (parsed < keys.length) → if (true)': alwaysLooks,
  'if (parsed < keys.length) → (removed)': alwaysLooks,
}

type Mutant = {
  file: string
  line: number
  before: string
  after: string
  code: string
  promise?: string
}

const replacements: [RegExp, ...string[]][] = [
  [/===/gu, '!=='],
  [/!==/gu, '==='],
  [/ < /gu, ' <= ', ' >= '],
  [/&&/gu, '||'],
  [/\|\|/gu, '&&'],
  [/\?\?=/gu, '='],
  [/\?\?(?!=)/gu, '&&'],
  [/ \? /gu, ' && false ? ', ' || true ? '],
  [/\+\+/gu, '--'],
  [/ \+ /gu, ' - '],
  [/!(?!=)/gu, ''],
  [/\b0\b/gu, '1'],
  [/\bcontinue\b/gu, 'break'],
  [/, \.\.\.\w+/gu, ''],
  [/\.\.\.\w+, /gu, ''],
  [/\bhasOwn\((\w+), (\w+)\)/gu, '($2 in $1)'],
  // A direct call skips result validation at just one parser boundary.
  [/\brun\((\w+(?:\(\w+\))?), /gu, '$1('],
  [/run\(next, result\.value\)/gu, '($&, $&)'],
  [/keys\.some\(\(key\) => hasOwn\(Object\.prototype, key\)\)/gu, 'false'],
  [/Number\.isFinite/gu, 'Number.isInteger', '!Number.isNaN'],
  [/Array\.isArray\(/gu, 'Boolean('],
]

/** Keeps the length of `code`, so that offsets into the result also apply to `code`. */
const withoutProse = (code: string) =>
  code.replaceAll(/\/\/.*|\/\*[\s\S]*?\*\/|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/gu, (match) =>
    match[0] === '/'
      ? match.replaceAll(/\S/gu, ' ')
      : match[0] + '_'.repeat(match.length - 2) + match[0],
  )

function closingParenthesis(code: string, open: number): number {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth++
    else if (code[i] === ')' && --depth === 0) return i
  }
  throw new Error(`Unbalanced parentheses at ${open}`)
}

function mutate(file: string): Mutant[] {
  // Without types, any text that still looks like an operator is one.
  const original = stripTypeScriptTypes(read(file))
  const code = withoutProse(original)
  const edits: { start: number; end: number; text: string }[] = []

  for (const [pattern, ...texts] of replacements)
    for (const match of code.matchAll(pattern))
      for (const text of texts)
        edits.push({
          start: match.index,
          end: match.index + match[0].length,
          text: match[0].replace(new RegExp(pattern.source, 'u'), text),
        })

  for (const match of code.matchAll(/'_*'|`_*`/gu))
    edits.push({ start: match.index, end: match.index + match[0].length, text: "'mutated'" })

  for (const match of code.matchAll(/\bif \(/gu)) {
    const start = match.index + match[0].length
    const end = closingParenthesis(code, start - 1)
    for (const text of ['true', 'false']) edits.push({ start, end, text })
  }

  let offset = 0
  for (const line of code.split('\n')) {
    // Removing a top-level line always fails the tests.
    if (/^\s+\S/u.test(line)) edits.push({ start: offset, end: offset + line.length, text: '' })
    offset += line.length + 1
  }

  const seen = new Set([normalise(original)])
  return edits.flatMap(({ start, end, text }) => {
    const mutated = original.slice(0, start) + text + original.slice(end)
    const form = normalise(mutated)
    if (form === undefined || seen.has(form)) return []
    seen.add(form)
    const line = original.slice(0, start).split('\n').length
    const lineOf = (whole: string) => whole.split('\n')[line - 1]!.trim()
    return [
      {
        file,
        line,
        before: lineOf(original),
        after: lineOf(mutated) || '(removed)',
        code: mutated,
      },
    ]
  })
}

function normalise(code: string): string | undefined {
  try {
    return transformSync(code, { minify: true, logLevel: 'silent' }).code
  } catch {
    return undefined
  }
}

function makeCopy(): string {
  const copy = mkdtempSync(join(tmpdir(), 'tiny-mutate-'))
  // The `./index.js` import in standard.ts prefers compiled output, if there is any beside the source.
  cpSync(join(root, 'src'), join(copy, 'src'), {
    recursive: true,
    filter: (path) => !/\.(js|d\.ts)$/u.test(path),
  })
  cpSync(join(root, 'testing'), join(copy, 'testing'), {
    recursive: true,
    filter: (path) =>
      !path.endsWith('dist') && !path.endsWith('.test.ts') && !path.endsWith('node_modules'),
  })
  for (const name of ['test', 'package.json', 'tsconfig.json', 'vitest.config.ts'])
    if (existsSync(join(root, name)))
      cpSync(join(root, name), join(copy, name), { recursive: true })
  symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'), 'junction')
  return copy
}

/** Running out of time counts as failing, because some mutants never finish. */
const testsPass = (copy: string, timeout: number): Promise<{ passed: boolean; output: string }> =>
  new Promise((resolve, reject) => {
    const vitest = join(root, 'node_modules/vitest/vitest.mjs')
    const child = spawn(
      process.execPath,
      // Threads, unlike forks, die with the process when it is killed.
      [
        '--max-old-space-size=1024',
        vitest,
        'run',
        '--bail=1',
        '--pool=threads',
        '--maxWorkers=1',
        // Concurrent mutation workers make wall-clock limits unreliable. pnpm check runs these.
        '--exclude=test/cost.test.ts',
        '--exclude=test/readme.test.ts',
        '--exclude=test/consumer.test.ts',
        ...process.argv.slice(2),
      ],
      { cwd: copy, timeout, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let output = ''
    child.stdout.on('data', (data: Buffer) => {
      output += data.toString()
    })
    child.stderr.on('data', (data: Buffer) => {
      output += data.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => {
      resolve({ passed: code === 0, output })
    })
  })

const read = (file: string) => readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n')
const mutants = [
  ...['src/index.ts', 'src/standard.ts'].flatMap((file) => mutate(file)),
  ...brokenPromises(read),
]
const copies: string[] = []
const survivors: Mutant[] = []

try {
  copies.push(makeCopy())
  const started = performance.now()
  const baseline = await testsPass(copies[0]!, 120_000)
  if (!baseline.passed) throw new Error(`The tests fail without any mutation:\n${baseline.output}`)
  const timeout = Math.round(10_000 + 5 * (performance.now() - started))
  while (copies.length < WORKERS) copies.push(makeCopy())

  const queue = [...mutants]
  await Promise.all(
    copies.map(async (copy) => {
      for (let mutant = queue.shift(); mutant; mutant = queue.shift()) {
        writeFileSync(join(copy, mutant.file), mutant.code)
        if ((await testsPass(copy, timeout)).passed) survivors.push(mutant)
        writeFileSync(join(copy, mutant.file), read(mutant.file))
      }
    }),
  )
} finally {
  for (const copy of copies) rmSync(copy, { recursive: true, force: true })
}

let unexplained = 0
for (const mutant of survivors.toSorted((a, b) => a.line - b.line)) {
  const reason = equivalent[`${mutant.before} → ${mutant.after}`]
  if (reason === undefined) unexplained++
  console.log(
    `${reason === undefined ? 'SURVIVED' : 'equivalent'} ${mutant.file}:${mutant.line}\n  - ${mutant.before}\n  + ${mutant.after}`,
  )
  if (reason !== undefined) console.log(`  ${reason}`)
  if (mutant.promise !== undefined) console.log(`  breaks the promise "${mutant.promise}"`)
}
console.log(
  `${mutants.length} mutants: ${mutants.length - survivors.length} killed, ` +
    `${survivors.length - unexplained} equivalent, ${unexplained} survived`,
)
if (unexplained) process.exitCode = 1
