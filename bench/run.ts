// pnpm bench [filter] [--quick]
//
// `filter` is a regular expression matched against "scenario/library", e.g. "medium/(tiny|zod)$".
// Only a full run writes bench/results.json.
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'
import { fastProcessors, node } from './node.ts'
import { scenarios } from './scenarios.ts'

const libraries = ['tiny', 'valibot', 'zod', 'zod-jitless', 'arktype'] as const
export type LibraryName = (typeof libraries)[number]

/** Times are in nanoseconds per operation. */
export type ChildResult = { p50: number; p99: number; avg: number; ticks: number }

type Summary = {
  scenario: string
  library: string
  p50: number
  p50Low: number
  p50High: number
  p99: number
  processes: number
}

const root = fileURLToPath(new URL('..', import.meta.url))
const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: { quick: { type: 'boolean', default: false } },
})
const filter = new RegExp(positionals[0] ?? '', 'u')
const full = !flags.quick && positionals.length === 0
const [processes, milliseconds, coldStarts] = flags.quick ? [1, 100, 5] : [3, 250, 20]

const quantile = (sorted: readonly number[], q: number) =>
  sorted[Math.round(q * (sorted.length - 1))]!
const ascending = (values: readonly number[]) => values.toSorted((a, b) => a - b)

/** Interleaves the cases, so that a machine that slows down does not penalise one library. */
const rounds = function* <T>(cases: readonly T[], count: number) {
  for (let round = 0; round < count; round++)
    for (let i = 0; i < cases.length; i++) yield cases[(i + round) % cases.length]!
}

const time = (library: string, scenario: string) =>
  JSON.parse(
    node(
      ['--expose-gc', 'bench/child.ts', library, scenario, String(milliseconds)],
      root,
      processors,
    ),
  ) as ChildResult

const timeHot = (): Summary[] => {
  const cases = [...Object.keys(scenarios), 'construct'].flatMap((scenario) =>
    libraries
      .filter((library) => filter.test(`${scenario}/${library}`))
      .map((library) => ({ scenario, library, results: [] as ChildResult[] })),
  )
  let done = 0
  for (const { scenario, library, results } of rounds(cases, processes)) {
    if (process.stderr.isTTY)
      process.stderr.write(
        `\r[${++done}/${cases.length * processes}] ${scenario}/${library}`.padEnd(60),
      )
    results.push(time(library, scenario))
  }
  if (process.stderr.isTTY) process.stderr.write('\r'.padEnd(61) + '\r')
  return cases.map(({ scenario, library, results }) => {
    const p50s = ascending(results.map((r) => r.p50))
    return {
      scenario,
      library,
      p50: quantile(p50s, 0.5),
      p50Low: p50s[0]!,
      p50High: p50s.at(-1)!,
      p99: quantile(ascending(results.map((r) => r.p99)), 0.5),
      processes,
    }
  })
}

const timeColdStart = async (): Promise<Summary[]> => {
  const scenario = 'cold-start'
  const cases = ['tiny', 'valibot', 'zod-mini', 'zod', 'arktype']
    .filter((library) => filter.test(`${scenario}/${library}`))
    .map((library) => ({ library, samples: [] as number[] }))
  if (cases.length === 0) return []

  const directory = mkdtempSync(join(tmpdir(), 'tiny-bench-'))
  try {
    await build({
      entryPoints: cases.map(({ library }) => join(root, `bench/fixtures/medium/${library}.ts`)),
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'node',
      outdir: directory,
      outExtension: { '.js': '.mjs' },
    })
    const input = join(directory, 'input.mjs')
    await build({
      stdin: {
        contents: `import { project } from './bench/fixtures/samples.ts'; export default project(1)`,
        resolveDir: root,
      },
      bundle: true,
      format: 'esm',
      outfile: input,
    })
    const main = join(directory, 'main.mjs')
    writeFileSync(
      main,
      `import input from './input.mjs'
       const url = process.argv[2]
       const start = performance.now()
       const { check } = await import(url)
       const result = check(input)
       const end = performance.now()
       if (!('data' in result)) throw new Error(JSON.stringify(result))
       console.log((end - start) * 1e6)`,
    )
    // The first round only fills the operating system's file cache.
    for (const [i, { library, samples }] of [...rounds(cases, coldStarts + 1)].entries()) {
      const url = pathToFileURL(join(directory, `${library}.mjs`)).href
      const sample = Number(node([main, url], root, processors))
      if (i >= cases.length) samples.push(sample)
    }
  } finally {
    rmSync(directory, { recursive: true })
  }
  return cases.map(({ library, samples }) => {
    const sorted = ascending(samples)
    return {
      scenario,
      library,
      p50: quantile(sorted, 0.5),
      p50Low: quantile(sorted, 0.25),
      p50High: quantile(sorted, 0.75),
      p99: quantile(sorted, 0.99),
      processes: samples.length,
    }
  })
}

const formatDuration = (ns: number) =>
  ns < 1e3
    ? `${ns.toFixed(0)} ns`
    : ns < 1e6
      ? `${(ns / 1e3).toFixed(2)} us`
      : `${(ns / 1e6).toFixed(2)} ms`

const print = (summaries: readonly Summary[]) => {
  for (const scenario of new Set(summaries.map((s) => s.scenario))) {
    const group = summaries.filter((s) => s.scenario === scenario)
    const description = scenarios[scenario]?.description
    console.log(`\n${scenario}${description === undefined ? '' : `: ${description}`}`)
    console.log(
      `  ${'library'.padEnd(12)}${['p50', 'p50 spread', 'p99', 'time vs tiny'].map((h, i) => h.padStart(i === 1 ? 23 : 13)).join('')}`,
    )
    const tiny = group.find((s) => s.library === 'tiny')
    for (const { library, p50, p50Low, p50High, p99 } of group) {
      const noisy = p50High / p50Low > 1.2 ? '  noisy' : ''
      console.log(
        `  ${library.padEnd(12)}${formatDuration(p50).padStart(13)}${`${formatDuration(p50Low)} - ${formatDuration(p50High)}`.padStart(23)}` +
          `${formatDuration(p99).padStart(13)}${(tiny ? `${(p50 / tiny.p50).toFixed(2)}x` : '-').padStart(13)}${noisy}`,
      )
    }
  }
}

const version = (name: string): string => {
  const manifest = readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')
  return (JSON.parse(manifest) as { version: string }).version
}

const started = performance.now()
execSync('pnpm run build', { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
const processors = fastProcessors(root)
const results = [...timeHot(), ...(await timeColdStart())]
const environment = {
  date: new Date().toISOString(),
  cpu: cpus()[0]?.model.trim(),
  pinnedTo: processors?.join(',') ?? 'not pinned',
  platform: `${process.platform} ${process.arch}`,
  node: process.version,
  v8: process.versions.v8,
  libraries: Object.fromEntries(
    ['valibot', 'zod', 'arktype', 'mitata'].map((name) => [name, version(name)]),
  ),
}

console.log(`pinned to processors: ${environment.pinnedTo}`)
console.log(
  `${environment.cpu}, node ${environment.node}, ${JSON.stringify(environment.libraries)}`,
)
print(results)
console.log(
  '\nEvery library returns a new value except arktype, which returns its input unless it has to strip keys.',
)
console.log(`\ntook ${((performance.now() - started) / 1000).toFixed(0)} s`)
if (full) {
  writeFileSync(
    join(root, 'bench/results.json'),
    JSON.stringify({ environment, unit: 'ns', results }, null, 2) + '\n',
  )
  console.log('wrote bench/results.json')
} else console.log('partial run: bench/results.json left alone')
