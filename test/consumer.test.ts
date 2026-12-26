import { execFileSync, execSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const tsc = join(root, 'node_modules/typescript/bin/tsc')
let project: string

const run = (...args: string[]) => {
  try {
    return execFileSync(process.execPath, args, { cwd: project, encoding: 'utf8' })
  } catch (error) {
    // tsc reports on stdout, which the error's own message leaves out.
    throw new Error((error as { stdout: string }).stdout, { cause: error })
  }
}

beforeAll(() => {
  project = mkdtempSync(join(tmpdir(), 'tiny-consumer-'))
  const installed = join(project, 'node_modules/@rabuckley/tiny')
  mkdirSync(installed, { recursive: true })
  cpSync(join(root, 'package.json'), join(installed, 'package.json'))
  run(tsc, '-p', join(root, 'tsconfig.build.json'), '--outDir', join(installed, 'dist'))
  writeFileSync(join(project, 'package.json'), '{ "type": "module" }')
})

afterAll(() => {
  rmSync(project, { recursive: true, force: true })
})

test('packing builds current entry points and excludes leftovers', { timeout: 30_000 }, () => {
  const cwd = join(project, 'package')
  mkdirSync(join(cwd, 'dist'), { recursive: true })
  for (const file of ['src', 'tsconfig.json', 'tsconfig.build.json', 'package.json'])
    cpSync(join(root, file), join(cwd, file), { recursive: true })
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'junction')
  writeFileSync(join(cwd, 'dist/index.js'), 'stale')
  writeFileSync(join(cwd, 'dist/formats.js'), '')
  writeFileSync(join(cwd, 'dist/formats.d.ts'), '')
  const output = execSync('npm pack --dry-run --json', { cwd, encoding: 'utf8' })
  expect(readFileSync(join(cwd, 'dist/index.js'), 'utf8')).toBe(
    readFileSync(join(project, 'node_modules/@rabuckley/tiny/dist/index.js'), 'utf8'),
  )
  const files: { path: string }[] = JSON.parse(output)[0].files
  expect(files.map(({ path }) => path).toSorted()).toEqual([
    'dist/index.d.ts',
    'dist/index.js',
    'dist/standard.d.ts',
    'dist/standard.js',
    'package.json',
  ])
})

test.for(['index', 'standard'])('the published types of %s are as recorded', async (name) => {
  const declarations = readFileSync(
    join(project, 'node_modules/@rabuckley/tiny/dist', `${name}.d.ts`),
    'utf8',
  )
  await expect(declarations.replaceAll('\r\n', '\n')).toMatchFileSnapshot(`api/${name}.d.ts.snap`)
})

const exportsOfEveryKind = `
import * as t from '@rabuckley/tiny'
import { standard } from '@rabuckley/tiny/standard'

export type { Fail, Result } from '@rabuckley/tiny'
export const User = t.object({ name: t.string, age: t.optional(t.number) })
export const Pair = t.tuple(t.string, t.array(t.record(t.boolean)))
export const Circle = t.object({ type: t.literal('circle'), radius: t.number })
export const Shape = t.tagged('type', { circle: Circle })
export const Login = standard(User)
export const day = (input: unknown) => (input instanceof Date ? t.ok(input) : t.fail('expected date'))
export const nonEmpty = (s: string) => (s ? t.ok(s) : t.fail('expected text'))
export const Name = t.pipe(t.string, nonEmpty)
export const Even = t.check(t.number, (n) => n % 2 === 0, 'expected even number')
export const later = t.pipe(t.string, (s) => t.ok(Promise.resolve(s)))
export const nullable = <P extends t.Parser<unknown>>(parser: P) =>
  t.union(parser, t.literal(null))
export const taggedBy = <P extends t.Parser<unknown>>(parser: P) => t.tagged('type', { a: parser })
export const result = User({ name: 'Ada' })
export const failure = t.fail('no')
`

const examples = [
  ...readFileSync(join(root, 'README.md'), 'utf8').matchAll(/```ts\n([\s\S]*?)```/gu),
].map(([, code]) => code!.replaceAll(/^(?=(?:const|type) )/gmu, 'export '))

test.for([
  ['nodenext', 'nodenext'],
  ['esnext', 'bundler'],
] as const)(
  'its declarations can be emitted and used (module %s)',
  { timeout: 60_000 },
  ([module, moduleResolution]) => {
    const source = join(project, 'src')
    rmSync(source, { recursive: true, force: true })
    mkdirSync(source)
    for (const [i, code] of [exportsOfEveryKind, ...examples].entries())
      writeFileSync(join(source, `module${i}.ts`), code)
    writeFileSync(
      join(project, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'es2022',
          lib: ['es2022', 'dom'],
          module,
          moduleResolution,
          types: [],
          strict: true,
          declaration: true,
          skipLibCheck: false,
          rootDir: 'src',
          outDir: 'out',
        },
        include: ['src'],
      }),
    )
    run(tsc)

    writeFileSync(
      join(project, 'use.ts'),
      `import { day, result, type Result } from './out/module0.js'
     const date: Result<Date> = day(1)
     if (result.issues) throw new Error('unexpected failure')
     result.value.name satisfies string
     console.log(Boolean(date.issues), result.value)`,
    )
    run(
      tsc,
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--module',
      module,
      '--target',
      'es2022',
      '--moduleResolution',
      moduleResolution,
      '--lib',
      'es2022,dom',
      '--types',
      '',
      'use.ts',
    )
    expect(run('use.ts')).toBe("true { name: 'Ada' }\n")
  },
)
