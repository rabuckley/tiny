import { Assert, type AssertStrict } from 'node:assert'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { samples } from '../bench/fixtures/samples.ts'

const GZIP_BUDGET = 1352
const assert: AssertStrict = new Assert({ strict: true, skipPrototype: true })

const root = fileURLToPath(new URL('..', import.meta.url))
const libraries = ['tiny', 'valibot', 'zod-mini', 'zod'] as const
type Library = (typeof libraries)[number]
type Size = { raw: number; gzip: number; brotli: number }

const bundle = async (entry: string) => {
  const { outputFiles } = await build({
    stdin: { contents: entry, resolveDir: root, loader: 'ts' },
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    write: false,
  })
  return outputFiles[0]!.contents
}

const measure = (code: Uint8Array): Size => ({
  raw: code.length,
  gzip: gzipSync(code, { level: 9 }).length,
  brotli: brotliCompressSync(code, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
})

type Program = { check: (input: unknown) => { data?: unknown; errors?: readonly unknown[] } }

const importCode = async (code: Uint8Array) =>
  (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as Program

const assertEquivalent = async (
  code: Uint8Array,
  scenario: keyof typeof samples,
  label: string,
) => {
  const { check } = await importCode(code)
  for (const input of samples[scenario].accepts)
    assert.deepEqual(check(input), { data: input }, `${label} should accept its sample`)
  for (const input of samples[scenario].rejects)
    assert.ok(
      (check(input).errors ?? []).length > 0,
      `${label} should reject ${JSON.stringify(input)}`,
    )
}

const print = (scenario: string, sizes: Partial<Record<string, Size>>, baseline: Size) => {
  console.log(`\n${scenario}`)
  console.log(
    `  ${'library'.padEnd(18)}${['raw', 'gzip', 'brotli', 'gzip vs tiny'].map((h) => h.padStart(13)).join('')}`,
  )
  for (const [name, size] of Object.entries(sizes)) {
    if (!size) continue
    const cells = [size.raw, size.gzip, size.brotli, `${(size.gzip / baseline.gzip).toFixed(1)}x`]
    console.log(`  ${name.padEnd(18)}${cells.map((c) => String(c).padStart(13)).join('')}`)
  }
}

execSync('pnpm run build', { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })

for (const scenario of ['string', 'login', 'medium'] as const) {
  const sizes = {} as Record<Library, Size>
  for (const library of libraries) {
    const code = await bundle(`export { check } from './bench/fixtures/${scenario}/${library}.ts'`)
    await assertEquivalent(code, scenario, `${library} ${scenario}`)
    sizes[library] = measure(code)
  }
  print(`${scenario} (schema, parse call and any user code it needs)`, sizes, sizes.tiny)
}

const whole = async (...modules: string[]) =>
  measure(await bundle(modules.map((name) => `export * from '${name}'`).join('\n')))

const tiny = await whole('@rabuckley/tiny')
print(
  'whole library (every export)',
  {
    tiny,
    'tiny + standard': await whole('@rabuckley/tiny', '@rabuckley/tiny/standard'),
    valibot: await whole('valibot'),
    'zod-mini': await whole('zod/mini'),
    zod: await whole('zod'),
  },
  tiny,
)

const within = tiny.gzip <= GZIP_BUDGET
console.log(
  `\ntiny is ${tiny.gzip} B gzipped; the budget is ${GZIP_BUDGET} B: ${within ? 'ok' : 'OVER BUDGET'}`,
)
if (!within) process.exitCode = 1
