import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'
import { brokenPromises } from '../scripts/broken-promises.ts'

const root = resolve(import.meta.dirname, '..')
const examples = [
  ...readFileSync(join(root, 'README.md'), 'utf8').matchAll(/```ts\n([\s\S]*?)```/gu),
]

test('the documented promises still generate mutations against the current source', () => {
  const mutations = brokenPromises((file) =>
    readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n'),
  )
  expect(mutations.length).toBeGreaterThan(0)
})

test('the examples in the README compile and run', () => {
  expect(examples.length).toBeGreaterThan(2)
  const directory = mkdtempSync(join(root, 'test', '.readme-'))
  try {
    const files = examples.map(([, code], i) => {
      const file = join(directory, `example${i}.ts`)
      writeFileSync(
        file,
        code!
          .replaceAll('@rabuckley/tiny/standard', '../../src/standard.ts')
          .replaceAll('@rabuckley/tiny', '../../src/index.ts') + '\nexport {}\n',
      )
      return file
    })
    const run = (...args: string[]) =>
      execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
    writeFileSync(
      join(directory, 'tsconfig.json'),
      JSON.stringify({
        extends: '../../tsconfig.json',
        compilerOptions: { types: ['node'] },
        include: ['*.ts'],
      }),
    )
    run(join(root, 'node_modules/typescript/bin/tsc'), '-p', directory)
    // Node cannot resolve the './index.js' that standard.ts imports, because only dist has that file.
    const outputs = files
      .filter((_, i) => !examples[i]![1]!.includes('/standard'))
      .map((file) => run(file))
    expect(outputs[0]).toContain("message: 'expected email', path: [ 'email' ]")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}, 30_000)

test('the README shows messages that a form library has joined', () => {
  const [, example] = examples.find(([, code]) => code!.includes('const show =')) ?? []
  const directory = mkdtempSync(join(root, 'test', '.readme-'))
  try {
    const file = join(directory, 'show.ts')
    writeFileSync(
      file,
      example!.replaceAll('@rabuckley/tiny', '../../src/index.ts') +
        String.raw`
const shown = (...parsers: Parser<unknown>[]) =>
  show(
    parsers
      .flatMap((parser) => (keyed(parser)(0) as Fail).issues.map((issue) => issue.message))
      .join('\n'),
  )
const missing: Parser<unknown> = () => new Fail([{ message: 'missing key', path: [] }])
console.log(
  'shown: ' +
    JSON.stringify([
      shown(literal('a', 'b')),
      shown(literal('a'), missing, string, literal('b')),
      shown(literal('\0'), literal('\n')),
      show('missing key'),
      show('from setError'),
    ]),
)
`,
    )
    const output = execFileSync(process.execPath, [file], { cwd: root, encoding: 'utf8' })
    expect(JSON.parse(/^shown: (.*)$/mu.exec(output)![1]!)).toStrictEqual([
      'attendu : a ou b',
      'attendu : a\nchamp manquant\nexpected string\nattendu : b',
      'attendu : \0\nattendu : \n',
      'champ manquant',
      'from setError',
    ])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}, 30_000)
